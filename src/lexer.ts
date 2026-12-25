/**
 * Shell-aware lexer. Each dialect (bash/zsh/dash, PowerShell, cmd.exe) has its own quoting,
 * escaping, comment and redirection rules: reading one with the rules of another is how commands
 * hide. The lexer runs in a single linear pass and reports what it could not read (`problems`),
 * so that the caller can refuse instead of guessing.
 */

export type Dialect = "bash" | "powershell" | "cmd";

export interface Word {
  /** Text exactly as written. */
  raw: string;
  /** Text after quote and escape removal. Expansions are left as written. */
  text: string;
  /** Some part was quoted or escaped. */
  quoted: boolean;
  /** Holds an expansion whose value cannot be known here (`$x`, `$(...)`, `%x%`, `$'...'`). */
  dynamic: boolean;
  /** Holds an unquoted glob (`*`, `?`, `[`) or brace expansion (`{a,b}`). */
  glob: boolean;
}

export interface Redirect {
  op: string;
  target: Word;
  /** Writes to something other than another descriptor or the null device. */
  writesFile: boolean;
}

export interface Segment {
  raw: string;
  words: Word[];
  redirects: Redirect[];
  /** Operator before this segment. */
  precedingOperator: string;
  /** Text fed to stdin by a heredoc or here-string. */
  stdin: string[];
  /** Commands in `$(...)`, backticks, `<(...)` or PowerShell subexpressions of this segment. */
  substitutions: string[];
  /** Variables assigned by this statement (PowerShell `$x = ...`). */
  assigns: string[];
  /** PowerShell `& (...)` or `. (...)`: the program name is computed. */
  dynamicCall: boolean;
  /** PowerShell `&` or `.` before the program. Without it a string or variable is only a value. */
  called: boolean;
}

export interface LexResult {
  segments: Segment[];
  /** Names defined as shell functions. */
  functions: string[];
  problems: string[];
}

const BASH_OPERATOR_END = new Set([" ", "\t", "\n", "\r", ";", "&", "|", "<", ">", "(", ")"]);
const PS_SPACE = /[\s\u0085\u200b\ufeff]/;
const PS_SINGLE = /['\u2018\u2019\u201a\u201b]/;
const PS_DOUBLE = /["\u201c\u201d\u201e]/;
const PS_DASH = /^[\u2013\u2014\u2015]/;
const PS_ASSIGNMENT =
  /(?:\[[^\]\n]{0,200}\][ \t]*){0,4}\$(\{[^}\n]{1,200}\}|[\w:?]{1,200})(?:\.\w{1,100}|\[[^\]\n]{0,200}\]){0,8}(?:[ \t]*,[ \t]*\$[\w:]{1,100}){0,8}[ \t]*(?:[-+*/%]|\?\?)?=(?!=)[ \t]*/y;

/** Index just after the closing quote of a simple string, or -1. */
function skipPosixQuoted(src: string, start: number): number {
  const quote = src[start]!;
  for (let i = start + 1; i < src.length; i++) {
    if (quote === '"' && src[i] === "\\") i++;
    else if (src[i] === quote) return i + 1;
  }
  return -1;
}

/** Index of the parenthesis that closes the one at `open`, honouring quotes. -1 when missing. */
function findClosingParen(src: string, open: number, dialect: Dialect): number {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const ch = src[i]!;
    if (dialect === "powershell" ? ch === "`" : ch === "\\") {
      i++;
    } else if (dialect === "powershell" && (PS_SINGLE.test(ch) || PS_DOUBLE.test(ch))) {
      const same = PS_SINGLE.test(ch) ? PS_SINGLE : PS_DOUBLE;
      let j = i + 1;
      while (j < src.length && !same.test(src[j]!)) j += same === PS_DOUBLE && src[j] === "`" ? 2 : 1;
      if (j >= src.length) return -1;
      i = j;
    } else if (dialect !== "powershell" && (ch === "'" || ch === '"')) {
      const end = skipPosixQuoted(src, i);
      if (end < 0) return -1;
      i = end - 1;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")" && --depth === 0) {
      return i;
    }
  }
  return -1;
}

function decodeAnsiC(body: string): string {
  const simple: Record<string, string> = { n: "\n", t: "\t", r: "\r", "\\": "\\", "'": "'", '"': '"', "?": "?" };
  return body.replace(
    /\\(x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[\s\S])/g,
    (_all, esc: string) => {
      if (/^[xuU]./.test(esc)) {
        const code = parseInt(esc.slice(1), 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : "";
      }
      if (/^[0-7]/.test(esc)) return String.fromCharCode(parseInt(esc, 8) & 0xff);
      return simple[esc] ?? esc;
    },
  );
}

class Lexer {
  private readonly src: string;
  private readonly dialect: Dialect;
  private i = 0;
  private segments: Segment[] = [];
  private functions: string[] = [];
  private problems: string[] = [];

  private segStart = 0;
  private operator = "";
  private words: Word[] = [];
  private redirects: Redirect[] = [];
  private stdin: string[] = [];
  private substitutions: string[] = [];
  private assigns: string[] = [];
  private dynamicCall = false;
  private called = false;

  private inWord = false;
  private wordStart = 0;
  private text = "";
  private quoted = false;
  private dynamic = false;
  private glob = false;

  private pendingRedirect: { op: string; output: boolean; dup: boolean } | null = null;
  private pendingHeredocs: Array<{ delimiter: string; stripTabs: boolean; expand: boolean; owner: string[] }> = [];

  constructor(src: string, dialect: Dialect) {
    this.src = src;
    this.dialect = dialect;
  }

  run(): LexResult {
    if (this.dialect === "bash") this.lexBash();
    else if (this.dialect === "powershell") this.lexPowerShell();
    else this.lexCmd();
    this.endSegment("");
    if (this.pendingHeredocs.length > 0) this.problems.push("unterminated heredoc");
    return { segments: this.segments, functions: this.functions, problems: this.problems };
  }

  private begin(): void {
    if (!this.inWord) {
      this.inWord = true;
      this.wordStart = this.i;
    }
  }

  private add(text: string): void {
    this.begin();
    this.text += text;
  }

  private endWord(): void {
    if (!this.inWord) return;
    const raw = this.src.slice(this.wordStart, this.i);
    let glob = this.glob;
    if (this.dialect === "bash" && !/^\$?["']/.test(raw) && raw.match(/\{[^{}]*\}/g)?.some((b) => /,|\.\./.test(b))) glob = true;
    if (raw === "[" || raw === "[[") glob = false; // the test command
    if (this.dialect === "powershell" && raw === "--%") this.problems.push("'--%' changes how the rest of the line is read");
    const word: Word = { raw, text: this.text, quoted: this.quoted, dynamic: this.dynamic, glob };
    this.inWord = false;
    this.text = "";
    this.quoted = false;
    this.dynamic = false;
    this.glob = false;

    const redirect = this.pendingRedirect;
    if (redirect) {
      this.pendingRedirect = null;
      if (redirect.op === "<<<") {
        this.stdin.push(word.text);
        return;
      }
      const fdCopy = redirect.dup && /^(?:\d+-?|-)$/.test(word.text);
      const nullDevice = /^(?:\/dev\/(?:null|stdout|stderr|tty)|\$null)$/i.test(word.text) ||
        (this.dialect === "cmd" && /^nul$/i.test(word.text));
      this.redirects.push({
        op: redirect.op,
        target: word,
        writesFile: redirect.output && !fdCopy && !nullDevice,
      });
      return;
    }
    this.words.push(word);
  }

  private endSegment(nextOperator: string): void {
    this.endWord();
    if (this.pendingRedirect) {
      this.pendingRedirect = null;
      this.problems.push("redirection without a target");
    }
    const empty = !(
      this.words.length > 0 || this.redirects.length > 0 || this.stdin.length > 0 ||
      this.substitutions.length > 0 || this.assigns.length > 0 || this.dynamicCall
    );
    if (!empty) {
      this.segments.push({
        raw: this.src.slice(this.segStart, this.i).trim(),
        words: this.words,
        redirects: this.redirects,
        precedingOperator: this.operator,
        stdin: this.stdin,
        substitutions: this.substitutions,
        assigns: this.assigns,
        dynamicCall: this.dynamicCall,
        called: this.called,
      });
    }
    this.words = [];
    this.redirects = [];
    this.stdin = [];
    this.substitutions = [];
    this.assigns = [];
    this.dynamicCall = false;
    this.called = false;
    // `a &<newline>b` and `a |<newline>b`: the operator still applies to the next command
    if (!(empty && nextOperator === "\n" && /^[&|]+$/.test(this.operator))) this.operator = nextOperator;
  }

  private operatorAt(op: string): void {
    this.endSegment(op);
    this.i += op.length;
    this.segStart = this.i;
  }

  private startRedirect(op: string, output: boolean, dup: boolean): void {
    if (this.pendingRedirect) this.problems.push("redirection without a target");
    this.pendingRedirect = { op, output, dup };
  }

  /** `$(...)` and friends: keep the inner command for analysis and mark the word as unknown. */
  private takeParens(open: number): void {
    this.begin();
    const close = findClosingParen(this.src, open, this.dialect);
    if (close < 0) {
      this.problems.push("unterminated ( )");
      this.substitutions.push(this.src.slice(open + 1));
      this.text += this.src.slice(this.i);
      this.i = this.src.length;
    } else {
      this.substitutions.push(this.src.slice(open + 1, close));
      this.text += this.src.slice(this.i, close + 1);
      this.i = close + 1;
    }
    this.dynamic = true;
  }

  private takeBackticks(): void {
    this.begin();
    let body = "";
    let j = this.i + 1;
    for (; j < this.src.length && this.src[j] !== "`"; j++) {
      if (this.src[j] === "\\" && /[`\\$]/.test(this.src[j + 1] ?? "")) j++;
      body += this.src[j];
    }
    if (j >= this.src.length) this.problems.push("unterminated backtick");
    this.substitutions.push(body);
    this.text += this.src.slice(this.i, j + 1);
    this.i = Math.min(j + 1, this.src.length);
    this.dynamic = true;
  }

  /** `$` in bash, unquoted or inside double quotes. */
  private takeBashDollar(inDoubleQuotes: boolean): void {
    const { src } = this;
    const next = src[this.i + 1] ?? "";
    if (next === "(") {
      this.takeParens(this.i + 1);
      return;
    }
    if (next === "{") {
      this.begin();
      let depth = 0;
      let j = this.i + 1;
      for (; j < src.length; j++) {
        if (src[j] === "\\") j++;
        else if (src[j] === "{") depth++;
        else if (src[j] === "}" && --depth === 0) break;
      }
      const body = src.slice(this.i + 2, j);
      if (j >= src.length) this.problems.push("unterminated ${ }");
      for (const inner of lex(body.replace(/[;&|<>#\n]/g, " "), "bash").segments) {
        this.substitutions.push(...inner.substitutions);
      }
      this.text += src.slice(this.i, j + 1);
      this.i = Math.min(j + 1, src.length);
      this.dynamic = true;
      return;
    }
    if (!inDoubleQuotes && next === "'") {
      this.begin();
      let j = this.i + 2;
      while (j < src.length && src[j] !== "'") j += src[j] === "\\" ? 2 : 1;
      if (j >= src.length) this.problems.push("unterminated quote");
      const body = src.slice(this.i + 2, j);
      if (/\\'/.test(body)) this.problems.push("$'...' with an escaped quote ends elsewhere in plain sh");
      this.text += decodeAnsiC(body);
      this.i = Math.min(j + 1, src.length);
      this.quoted = true;
      return;
    }
    if (!inDoubleQuotes && next === '"') {
      this.i++;
      return;
    }
    if (/[A-Za-z0-9_@*#?$!-]/.test(next)) {
      this.dynamic = true;
      this.add("$" + next);
      this.i += 2;
      return;
    }
    this.add("$");
    this.i++;
  }

  private takeBashDoubleQuoted(): void {
    const { src } = this;
    this.begin();
    this.quoted = true;
    this.i++;
    while (this.i < src.length) {
      const ch = src[this.i]!;
      if (ch === '"') {
        this.i++;
        return;
      }
      if (ch === "\\") {
        const next = src[this.i + 1] ?? "";
        if (next !== "\n") this.text += /[$`"\\]/.test(next) ? next : ch + next;
        this.i += 2;
      } else if (ch === "$") {
        this.takeBashDollar(true);
      } else if (ch === "`") {
        this.takeBackticks();
      } else {
        this.text += ch;
        this.i++;
      }
    }
    this.i = src.length;
    this.problems.push("unterminated quote");
  }

  private readHeredocBodies(): void {
    // this.i is just after the newline that starts the bodies
    for (const doc of this.pendingHeredocs) {
      let body = "";
      let found = false;
      while (this.i < this.src.length) {
        const nl = this.src.indexOf("\n", this.i);
        const end = nl < 0 ? this.src.length : nl;
        let line = this.src.slice(this.i, end).replace(/\r$/, "");
        if (doc.stripTabs) line = line.replace(/^\t+/, "");
        this.i = nl < 0 ? end : end + 1;
        if (line === doc.delimiter) {
          found = true;
          break;
        }
        body += line + "\n";
      }
      if (!found) this.problems.push("unterminated heredoc");
      doc.owner.push(body);
      if (doc.expand && /[$`]/.test(body)) {
        // Unquoted delimiter: the shell expands $(...) and backticks in the body.
        const inner = lex(`: "${body.replace(/"/g, " ")}"`, "bash");
        for (const seg of inner.segments) {
          for (const sub of seg.substitutions) {
            this.segments.push({
              raw: sub, words: [], redirects: [], precedingOperator: "", stdin: [],
              substitutions: [sub], assigns: [], dynamicCall: false, called: false,
            });
          }
        }
      }
    }
    this.pendingHeredocs = [];
  }

  private lexBash(): void {
    const { src } = this;
    while (this.i < src.length) {
      const ch = src[this.i]!;
      const next = src[this.i + 1] ?? "";

      if (ch === "\\") {
        if (next === "\n") {
          this.i += 2;
        } else if (next === "\r" && src[this.i + 2] === "\n") {
          this.i += 3;
        } else {
          this.add(next);
          this.quoted = true;
          this.i += 2;
          if (next === "") this.i = src.length;
        }
        continue;
      }
      if (ch === "'") {
        this.begin();
        const end = src.indexOf("'", this.i + 1);
        if (end < 0) this.problems.push("unterminated quote");
        this.text += src.slice(this.i + 1, end < 0 ? src.length : end);
        this.quoted = true;
        this.i = end < 0 ? src.length : end + 1;
        continue;
      }
      if (ch === '"') {
        this.takeBashDoubleQuoted();
        continue;
      }
      if (ch === "$") {
        this.takeBashDollar(false);
        continue;
      }
      if (ch === "`") {
        this.takeBackticks();
        continue;
      }
      if (ch === "#" && !this.inWord) {
        const nl = src.indexOf("\n", this.i);
        this.i = nl < 0 ? src.length : nl;
        continue;
      }
      if (ch === " " || ch === "\t") {
        this.endWord();
        this.i++;
        continue;
      }
      if (ch === "\n" || (ch === "\r" && next === "\n")) {
        const width = ch === "\r" ? 2 : 1;
        this.endSegment("\n");
        this.i += width;
        if (this.pendingHeredocs.length > 0) this.readHeredocBodies();
        this.segStart = this.i;
        continue;
      }
      if (ch === "<" || ch === ">") {
        this.lexBashRedirect(ch, next);
        continue;
      }
      if (ch === "&" && next === ">") {
        // bash: both streams to a file. dash: run in the background, then redirect. Split like
        // dash, so that a command after the target is still seen.
        this.endSegment("&>");
        this.i++;
        this.segStart = this.i;
        continue;
      }
      const two = ch + next;
      if (two === "&&" || two === "||" || two === "|&" || two === ";;") {
        this.operatorAt(two);
        continue;
      }
      if (ch === ";" || ch === "|" || ch === "&") {
        this.operatorAt(ch);
        continue;
      }
      if (ch === "(") {
        const close = /^\(\s*\)/.exec(src.slice(this.i, this.i + 40));
        if (close) {
          this.endWord();
          const name = this.words[this.words.length - 1];
          if (name) this.functions.push(name.text);
          this.words = [];
          this.i += close[0].length;
          this.segStart = this.i;
          continue;
        }
        if (this.inWord) this.glob = true; // extglob or zsh qualifier
        this.operatorAt("(");
        continue;
      }
      if (ch === ")") {
        this.operatorAt(")");
        continue;
      }
      if ((ch === "{" || ch === "}") && !this.inWord && (next === "" || BASH_OPERATOR_END.has(next))) {
        this.operatorAt(ch);
        continue;
      }
      if (ch === "*" || ch === "?" || ch === "[") this.glob = true;
      if (ch === "=" && !this.inWord && /[A-Za-z]/.test(next)) this.dynamic = true; // zsh `=npm`
      this.add(ch);
      this.i++;
    }
  }

  private lexBashRedirect(ch: string, next: string): void {
    const { src } = this;
    if (next === "(") {
      this.takeParens(this.i + 1);
      return;
    }
    // A number (or {name}) directly before the operator is a descriptor, not an argument.
    if (this.inWord && !this.quoted && /^(?:\d+|\{\w+\})$/.test(this.src.slice(this.wordStart, this.i))) {
      this.inWord = false;
      this.text = "";
      this.dynamic = false;
      this.glob = false;
    } else {
      this.endWord();
    }
    if (src.startsWith("<<<", this.i)) {
      this.startRedirect("<<<", false, false);
      this.i += 3;
      return;
    }
    if (src.startsWith("<<", this.i)) {
      const m = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s'"\\;&|<>()])+)/.exec(src.slice(this.i, this.i + 300));
      if (!m) {
        this.problems.push("unreadable heredoc");
        this.i += 2;
        return;
      }
      this.pendingHeredocs.push({
        delimiter: m[2]!.replace(/\\(.)|['"]/g, "$1"),
        stripTabs: m[1] === "-",
        expand: !/['"\\]/.test(m[2]!),
        owner: this.stdin,
      });
      this.stdin.push("");
      this.i += m[0].length;
      return;
    }
    const op = /^(?:>>|>\||>&|<>|<&|>|<)/.exec(src.slice(this.i, this.i + 2))![0];
    this.startRedirect(op, op !== "<" && op !== "<&", op.endsWith("&"));
    this.i += op.length;
    void ch;
  }

  private takePsDoubleQuoted(): void {
    const { src } = this;
    this.begin();
    this.quoted = true;
    this.i++;
    while (this.i < src.length) {
      const ch = src[this.i]!;
      if (PS_DOUBLE.test(ch)) {
        if (PS_DOUBLE.test(src[this.i + 1] ?? "")) {
          this.text += '"';
          this.i += 2;
          continue;
        }
        this.i++;
        return;
      }
      if (ch === "`") {
        this.text += src[this.i + 1] ?? "";
        this.i += 2;
      } else if (ch === "$" && src[this.i + 1] === "(") {
        this.takeParens(this.i + 1);
      } else {
        if (ch === "$" && /[\w{:?$^]/.test(src[this.i + 1] ?? "")) this.dynamic = true;
        this.text += ch;
        this.i++;
      }
    }
    this.i = src.length;
    this.problems.push("unterminated quote");
  }

  private lexPowerShell(): void {
    const { src } = this;
    let statementStart = true;
    while (this.i < src.length) {
      const ch = src[this.i]!;
      const next = src[this.i + 1] ?? "";

      if (statementStart && !this.inWord && (ch === "$" || ch === "[")) {
        PS_ASSIGNMENT.lastIndex = this.i;
        const m = PS_ASSIGNMENT.exec(src);
        if (m) {
          this.assigns.push(m[1]!.replace(/[{}]/g, ""));
          this.i += m[0].length;
          continue; // `$a = $b = npm ...` assigns twice
        }
      }

      if (ch === "\n" || ch === "\r") {
        this.operatorAt("\n");
        statementStart = true;
        continue;
      }
      if (PS_SPACE.test(ch)) {
        this.endWord();
        this.i++;
        continue;
      }
      if (ch === "<" && next === "#") {
        const end = src.indexOf("#>", this.i + 2);
        if (end < 0) this.problems.push("unterminated comment");
        this.endWord();
        this.i = end < 0 ? src.length : end + 2;
        continue;
      }
      if (ch === "#" && !this.inWord) {
        const nl = src.indexOf("\n", this.i);
        this.i = nl < 0 ? src.length : nl;
        continue;
      }
      if (ch === "`") {
        // Between words, an escaped space or newline is still a space; inside one it is a letter
        if (!this.inWord && (PS_SPACE.test(next) || next === "")) {
          this.i += 2;
          continue;
        }
        {
          this.add(next);
          this.quoted = true;
          this.i += 2;
          if (next === "") this.i = src.length;
        }
        statementStart = false;
        continue;
      }
      if (ch === "@" && !this.inWord && (PS_SINGLE.test(next) || PS_DOUBLE.test(next))) {
        const m = /^@.[ \t]*\r?\n/.exec(src.slice(this.i, this.i + 80));
        const literal = PS_SINGLE.test(next);
        if (m) {
          const closing = literal ? /\n['\u2018\u2019\u201a\u201b]@/g : /\n["\u201c\u201d\u201e]@/g;
          closing.lastIndex = this.i + m[0].length - 1;
          const end = closing.exec(src);
          if (!end) this.problems.push("unterminated here-string");
          const body = src.slice(this.i + m[0].length, end ? end.index : src.length);
          this.begin();
          this.quoted = true;
          this.text += body;
          if (!literal && body.includes("$(")) {
            this.dynamic = true;
            for (const seg of lex(`"${body.replace(/["`\u201c-\u201e]/g, " ")}"`, "powershell").segments) {
              this.substitutions.push(...seg.substitutions);
            }
          }
          this.i = end ? end.index + 3 : src.length;
          statementStart = false;
          continue;
        }
      }
      if (PS_SINGLE.test(ch)) {
        this.begin();
        this.quoted = true;
        this.i++;
        let closed = false;
        while (this.i < src.length) {
          if (PS_SINGLE.test(src[this.i]!)) {
            if (PS_SINGLE.test(src[this.i + 1] ?? "")) {
              this.text += "'";
              this.i += 2;
              continue;
            }
            this.i++;
            closed = true;
            break;
          }
          this.text += src[this.i++];
        }
        if (!closed) this.problems.push("unterminated quote");
        statementStart = false;
        continue;
      }
      if (PS_DOUBLE.test(ch)) {
        this.takePsDoubleQuoted();
        statementStart = false;
        continue;
      }
      if (ch === "$" && next === "(") {
        this.takeParens(this.i + 1);
        statementStart = false;
        continue;
      }
      if (ch === "<" || ch === ">") {
        const stream = this.src.slice(this.wordStart, this.i);
        if (this.inWord && !this.quoted && /^(?:\d|\*)$/.test(stream)) {
          this.inWord = false;
          this.text = "";
          this.glob = false;
        } else {
          this.endWord();
        }
        const op = src.startsWith(">>", this.i) ? ">>" : ch;
        this.i += op.length;
        // Only `2>&1` copies a stream; in `>&npm` the `&` runs npm
        const dup = /^&\d/.test(src.slice(this.i, this.i + 2)) && ch === ">";
        if (dup) this.i++;
        this.startRedirect(op, ch === ">", dup);
        continue;
      }
      if (ch === "&" && next !== "&" && statementStart && !this.inWord && this.words.length === 0 && !this.pendingRedirect) {
        this.callOperator();
        continue;
      }
      const two = ch + next;
      if (two === "&&" || two === "||") {
        this.operatorAt(two);
        statementStart = true;
        continue;
      }
      if (ch === ";" || ch === "|" || ch === "&") {
        this.operatorAt(ch);
        statementStart = true;
        continue;
      }
      if (ch === "(" || ch === ")" || ch === "{" || ch === "}") {
        if (this.inWord && ch === "{" && /\$$/.test(this.text)) {
          // ${name with spaces}
          const end = src.indexOf("}", this.i);
          this.dynamic = true;
          this.text += src.slice(this.i, end < 0 ? src.length : end + 1);
          this.i = end < 0 ? src.length : end + 1;
          continue;
        }
        const first = this.words[0]?.text.toLowerCase();
        if (ch === "{" && (first === "function" || first === "filter") && this.words[1]) {
          this.functions.push(this.words[1].text.replace(/^\w+:/, ""));
          this.words = [];
        }
        this.operatorAt(ch);
        statementStart = true;
        continue;
      }
      if (ch === "$") this.dynamic = true;
      if (ch === "@" && !this.inWord && /\w/.test(next)) this.dynamic = true; // splatting
      if (ch === "*" || ch === "?" || ch === "[") this.glob = true;
      this.add(!this.inWord && PS_DASH.test(ch) ? "-" : ch);
      this.i++;
      statementStart = false;
      if (this.text === "." && this.words.length === 0 && PS_SPACE.test(src[this.i] ?? "")) {
        this.inWord = false;
        this.text = "";
        this.callOperator(false);
      }
    }
  }

  /** `&` or `.` before a command. The name may be computed: `& (Get-Command npm)`. */
  private callOperator(consume = true): void {
    if (consume) this.i++;
    this.called = true;
    while (PS_SPACE.test(this.src[this.i] ?? "") && this.src[this.i] !== "\n") this.i++;
    const c = this.src[this.i];
    if (c === "(" || (c === "$" && this.src[this.i + 1] === "(")) this.dynamicCall = true;
  }

  private lexCmd(): void {
    const { src } = this;
    let inQuotes = false;
    while (this.i < src.length) {
      const ch = src[this.i]!;
      const next = src[this.i + 1] ?? "";
      if (ch === "\n" || ch === "\r") {
        inQuotes = false;
        this.operatorAt("\n");
        continue;
      }
      if (ch === "%" || ch === "!") {
        const m = /^([%!])[^%!\s]{1,120}\1/.exec(src.slice(this.i, this.i + 130)) ?? /^%%?[~\w*]/.exec(src.slice(this.i, this.i + 4));
        if (m) {
          this.dynamic = true;
          this.add(m[0]);
          this.i += m[0].length;
          continue;
        }
      }
      if (ch === '"') {
        this.begin();
        this.quoted = true;
        inQuotes = !inQuotes;
        this.i++;
        continue;
      }
      if (inQuotes) {
        this.add(ch);
        this.i++;
        continue;
      }
      if (ch === "^") {
        if (next === "\n") this.i += 2;
        else if (next === "\r") this.i += 3;
        else {
          this.add(next);
          this.quoted = true;
          this.i += 2;
          if (next === "") this.i = src.length;
        }
        continue;
      }
      if (ch === " " || ch === "\t" || ch === "," || ch === ";" || (ch === "=" && !this.inWord)) {
        this.endWord();
        this.i++;
        continue;
      }
      if (ch === "@" && !this.inWord) {
        this.i++;
        continue;
      }
      if (ch === "<" || ch === ">") {
        if (this.inWord && !this.quoted && /^\d$/.test(this.src.slice(this.wordStart, this.i))) {
          this.inWord = false;
          this.text = "";
        } else {
          this.endWord();
        }
        const op = src.startsWith(">>", this.i) ? ">>" : ch;
        this.i += op.length;
        const dup = src[this.i] === "&";
        if (dup) this.i++;
        this.startRedirect(op, ch === ">", dup);
        continue;
      }
      const two = ch + next;
      if (two === "&&" || two === "||") {
        this.operatorAt(two);
        continue;
      }
      if (ch === "&" || ch === "|" || ch === "(" || ch === ")") {
        this.operatorAt(ch);
        continue;
      }
      this.add(ch);
      this.i++;
    }
    // cmd.exe closes an open quote at the end of the line
  }
}

export function lex(src: string, dialect: Dialect): LexResult {
  return new Lexer(src, dialect).run();
}
