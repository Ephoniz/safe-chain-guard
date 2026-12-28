import { decodeAnsiC } from "./ansi-c.ts";
import { takeHeredocBodies, takeHeredocStart } from "./bash-heredoc.ts";
import { newSegment, type Reader, type Rule, type Shell } from "./reader.ts";
import { findSubstitutions, takeSubstitution } from "./substitution.ts";

/**
 * bash, and with it sh, dash and zsh. The rules say where one of those reads a line in another way
 * than bash.
 */
export const bash: Shell = {
  rules: [
    space,
    newline,
    comment,
    backslash,
    singleQuotes,
    doubleQuotes,
    dollar,
    backticks,
    redirection,
    redirectionOfBothStreams, // before operator: `&>` starts with one
    operator,
    functionDefinition, // before openParen: `()` starts with one
    openParen,
    brace,
    wildcard,
    zshCommandPath,
  ],
  finishWord(word) {
    if (hasBraceExpansion(word.raw)) word.glob = true;
  },
};

function space(reader: Reader): boolean {
  if (reader.char !== " " && reader.char !== "\t") return false;
  reader.endWord();
  reader.skip(1);
  return true;
}

/** The end of a command. The heredocs that it announced come next. */
function newline(reader: Reader): boolean {
  const isWindowsNewline = reader.lookingAt("\r\n");
  if (reader.char !== "\n" && !isWindowsNewline) return false;
  reader.takeOperator("\n", isWindowsNewline ? 2 : 1);
  for (const body of takeHeredocBodies(reader)) {
    for (const command of findSubstitutions(`"${body.replace(/"/g, " ")}"`, bash)) {
      reader.segments.push({ ...newSegment(""), raw: command, substitutions: [command] });
    }
  }
  reader.startSegment();
  return true;
}

/** `# ...`, but not `a#b`. */
function comment(reader: Reader): boolean {
  if (reader.char !== "#" || reader.inWord) return false;
  reader.skipToLineEnd();
  return true;
}

/** `a\ b` is one word. A backslash at the end of a line continues it: `np\<newline>m` is `npm`. */
function backslash(reader: Reader): boolean {
  if (reader.char !== "\\") return false;
  if (reader.next === "\n") {
    reader.skip(2);
  } else if (reader.lookingAt("\\\r\n")) {
    reader.skip(3);
  } else {
    reader.word.quoted = true;
    reader.take(2, reader.next);
  }
  return true;
}

/** `'...'`: nothing is special until the next quote. */
function singleQuotes(reader: Reader): boolean {
  if (reader.char !== "'") return false;
  const end = reader.findClosing("'", reader.position + 1, "unterminated quote");
  reader.word.quoted = true;
  reader.takeTo(end + 1, reader.source.slice(reader.position + 1, end));
  return true;
}

const INSIDE_DOUBLE_QUOTES: Rule[] = [backslashInDoubleQuotes, expansion, backticks];

/** `"..."`: only `$`, backticks and some escapes are special. */
function doubleQuotes(reader: Reader): boolean {
  if (reader.char !== '"') return false;
  reader.word.quoted = true;
  reader.take(1, "");
  while (!reader.atEnd) {
    if (reader.char === '"') {
      reader.skip(1);
      return true;
    }
    reader.readWith(INSIDE_DOUBLE_QUOTES);
  }
  reader.problems.push("unterminated quote");
  return true;
}

/** `"\$"` is `$`, but `"\d"` keeps its backslash. */
function backslashInDoubleQuotes(reader: Reader): boolean {
  if (reader.char !== "\\") return false;
  const { next } = reader;
  if (next === "\n") reader.skip(2);
  else reader.take(2, /[$`"\\]/.test(next) ? next : `\\${next}`);
  return true;
}

/** `$` outside double quotes, where it can also start a string. */
function dollar(reader: Reader): boolean {
  if (reader.char !== "$") return false;
  if (reader.next === "'") {
    ansiCString(reader);
  } else if (reader.next === '"') {
    reader.skip(1); // `$"..."` is a translated string: the same as `"..."`
  } else {
    expansion(reader);
  }
  return true;
}

/** `$(...)`, `${...}` or `$x`. */
function expansion(reader: Reader): boolean {
  if (reader.char !== "$") return false;
  if (reader.next === "(") {
    takeSubstitution(reader, skipQuoted);
  } else if (reader.next === "{") {
    parameterExpansion(reader);
  } else if (/[A-Za-z0-9_@*#?$!-]/.test(reader.next)) {
    reader.word.dynamic = true;
    reader.take(2);
  } else {
    reader.take(1);
  }
  return true;
}

/** `${a:-$(npm install x)}`: the default value can hold commands. */
function parameterExpansion(reader: Reader): void {
  const { source, position, segment } = reader;
  const end = findClosingBrace(source, position + 1);
  if (end >= source.length) reader.problems.push("unterminated ${ }");
  // Operators mean nothing here. Without them the text reads as the words of one command
  const words = source.slice(position + 2, end).replace(/[;&|<>#\n]/g, " ");
  segment.substitutions.push(...findSubstitutions(words, bash));
  reader.word.dynamic = true;
  reader.takeTo(end + 1);
}

function findClosingBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const char = source[i];
    if (char === "\\") i++;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return i;
  }
  return source.length;
}

/** `$'a\tb'`: a string with the escapes of C. sh does not know it, and ends `$'\''` at another quote. */
function ansiCString(reader: Reader): void {
  const { source } = reader;
  const start = reader.position + 2;
  let end = start;
  while (end < source.length && source[end] !== "'") end += source[end] === "\\" ? 2 : 1;
  if (end >= source.length) reader.problems.push("unterminated quote");
  const body = source.slice(start, end);
  if (body.includes("\\'")) {
    reader.problems.push("$'...' with an escaped quote ends elsewhere in plain sh");
  }
  reader.word.quoted = true;
  reader.takeTo(end + 1, decodeAnsiC(body));
}

/** The old form of `$(...)`. A backslash inside protects only a backtick, a backslash or a `$`. */
function backticks(reader: Reader): boolean {
  if (reader.char !== "`") return false;
  const { source } = reader;
  let command = "";
  let i = reader.position + 1;
  for (; i < source.length && source[i] !== "`"; i++) {
    if (source[i] === "\\" && /[`\\$]/.test(source.charAt(i + 1))) i++;
    command += source[i];
  }
  if (i >= source.length) reader.problems.push("unterminated backtick");
  reader.segment.substitutions.push(command);
  reader.word.dynamic = true;
  reader.takeTo(i + 1);
  return true;
}

/** Index after `\x`, `'...'` or `"..."`, or `index` itself if there is none. */
function skipQuoted(source: string, index: number): number {
  const quote = source[index];
  if (quote === "\\") return index + 2;
  if (quote !== "'" && quote !== '"') return index;
  let i = index + 1;
  while (i < source.length && source[i] !== quote) i += quote === '"' && source[i] === "\\" ? 2 : 1;
  return i + 1;
}

const REDIRECTION = /<<<|>>|>\||>&|<>|<&|>|</y;

/** `>f`, `2>&1`, `{fd}>f`, `<<E`, `<<<x`, and `<(...)`, which is not a redirection but an argument. */
function redirection(reader: Reader): boolean {
  if (reader.char !== "<" && reader.char !== ">") return false;
  if (reader.next === "(") {
    takeSubstitution(reader, skipQuoted);
    return true;
  }
  reader.endWordBeforeRedirect(/^(?:\d+|\{\w+\})$/);
  if (reader.lookingAt("<<") && !reader.lookingAt("<<<")) {
    takeHeredocStart(reader);
    return true;
  }
  const op = reader.match(REDIRECTION)?.[0] ?? reader.char;
  const writes = op !== "<" && op !== "<&" && op !== "<<<";
  reader.startRedirect({ op, writes, copiesStream: op.endsWith("&") });
  reader.skip(op.length);
  return true;
}

/**
 * `npm install x &>log`. bash sends both streams to the file; dash runs the command in the background
 * and then empties the file. Split like dash, so that a command after the file name is still seen.
 */
function redirectionOfBothStreams(reader: Reader): boolean {
  if (!reader.lookingAt("&>")) return false;
  reader.takeOperator("&>", 1);
  return true;
}

const OPERATOR = /&&|\|\||\|&|;;|[;|&)]/y;

function operator(reader: Reader): boolean {
  const found = reader.match(OPERATOR);
  if (!found) return false;
  reader.takeOperator(found[0]);
  return true;
}

/** `()` or `( )`. With more spaces than this, it is not seen as a function. */
const EMPTY_PARENS = /\(\s{0,38}\)/y;

/** `npm() { ... }` defines a function: from here on, `npm` is something else. */
function functionDefinition(reader: Reader): boolean {
  const parens = reader.char === "(" && reader.match(EMPTY_PARENS);
  if (!parens) return false;
  reader.endWord();
  const name = reader.segment.words.at(-1);
  if (name) reader.functions.push(name.text);
  reader.segment.words = [];
  reader.skip(parens[0].length);
  reader.startSegment();
  return true;
}

/** `(a; b)` runs commands. Directly after a word it is a pattern: `*.@(js|ts)`, or `*(.)` in zsh. */
function openParen(reader: Reader): boolean {
  if (reader.char !== "(") return false;
  if (reader.inWord) reader.word.glob = true;
  reader.takeOperator("(");
  return true;
}

/** `{ a; }` groups commands, but only if the brace stands alone: `{a}` is a word. */
function brace(reader: Reader): boolean {
  if (reader.inWord || (reader.char !== "{" && reader.char !== "}")) return false;
  if (!/^(?:[ \t\n\r;&|<>()]|$)/.test(reader.next)) return false;
  reader.takeOperator(reader.char);
  return true;
}

function wildcard(reader: Reader): boolean {
  if (!"*?[".includes(reader.char)) return false;
  reader.word.glob = true;
  reader.take(1);
  return true;
}

/** zsh replaces `=npm` with the path of npm. */
function zshCommandPath(reader: Reader): boolean {
  if (reader.char !== "=" || reader.inWord || !/[A-Za-z]/.test(reader.next)) return false;
  reader.word.dynamic = true;
  reader.take(1);
  return true;
}

/** `{a,b}` and `{1..9}` become several words. */
function hasBraceExpansion(raw: string): boolean {
  const startsQuoted = /^\$?["']/.test(raw);
  const groups = raw.match(/\{[^{}]*\}/g) ?? [];
  return !startsQuoted && groups.some((group) => /,|\.\./.test(group));
}
