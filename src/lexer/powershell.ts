import type { Reader, Rule, Shell } from "./reader.ts";
import { takeSubstitution } from "./substitution.ts";

/**
 * PowerShell, checked with version 7.4. A backtick escapes, not a backslash. It also takes the curly
 * quotes, long dashes and special spaces of a word processor for the plain ones.
 */
export const powershell: Shell = {
  rules: [
    newline, // before space: a newline is one too
    space,
    hashInWord, // before the comments
    blockComment, // before redirection: `<#` starts with one
    comment,
    assignment, // before variable: it starts with one
    hashtableValue,
    backtick,
    hereString, // before variable: `@` also starts one
    singleQuotes,
    doubleQuotes,
    subexpression, // before variable: `$` starts both
    variableInBraces, // the same
    redirection,
    callOperator, // before operator: `&` can be both
    dotOperator,
    operator,
    bracket,
    variable,
    wildcard,
    dash,
    invisibleCharacter,
  ],
  nullDevice: "$null",
  finishWord(word, reader) {
    if (word.raw === "--%") reader.problems.push("'--%' changes how the rest of the line is read");
  },
};

/** Every Unicode space and the next-line mark (U+0085), but not the byte order mark, which `\s` has. */
const SPACE = /(?!\ufeff)[\s\u0085]/;
const SINGLE_QUOTE = /['\u2018\u2019\u201a\u201b]/;
const DOUBLE_QUOTE = /["\u201c\u201d\u201e]/;

function newline(reader: Reader): boolean {
  if (reader.char !== "\n" && reader.char !== "\r") return false;
  reader.takeOperator("\n");
  return true;
}

function space(reader: Reader): boolean {
  if (!SPACE.test(reader.char)) return false;
  reader.endWord();
  reader.skip(1);
  return true;
}

/** In `a#b` and `a<#b`, `#` is a letter. After `'a'`, `$(a)` or `a,` a new word starts, and so a comment. */
function hashInWord(reader: Reader): boolean {
  const hash = reader.inWord && reader.match(/<?#/y);
  if (!hash) return false;
  const word = reader.rawWord;
  const last = word.slice(-1);
  const { quoted, glob } = reader.word; // a search in the text would be slow in `a#a#a#...`
  if (quoted || glob || /[,)\]]/.test(last)) reader.problems.push("a # after a quote or a bracket");
  if (/^@?['"\u2018-\u201e]/.test(word) || /[,)]/.test(last)) reader.endWord();
  else reader.take(hash[0].length);
  return true;
}

/** `<# ... #>` */
function blockComment(reader: Reader): boolean {
  if (!reader.lookingAt("<#")) return false;
  const end = reader.findClosing("#>", reader.position + 2, "unterminated comment");
  reader.skipTo(end + 2);
  return true;
}

const COMMENT = /#[^\r\n]*/y;

/** `# ...`. A `\r` alone also ends the line. */
function comment(reader: Reader): boolean {
  const found = reader.char === "#" && reader.match(COMMENT);
  if (!found) return false;
  reader.skip(found[0].length);
  return true;
}

/** The parts of `[int]$a.b[0], $c += `. */
const TYPES = String.raw`(?:\[[^\]\n]{0,200}\][ \t]*){0,4}`;
const VARIABLE = String.raw`\$(\{[^}\n]{1,200}\}|[\w:?]{1,200})`;
const MEMBERS = String.raw`(?:\.\w{1,100}|\[[^\]\n]{0,200}\]){0,8}`;
const MORE_VARIABLES = String.raw`(?:[ \t]*,[ \t]*\$[\w:]{1,100}){0,8}`;
const EQUALS = String.raw`[ \t]*(?:[-+*/%]|\?\?)?=(?!=)[ \t]*`;
const ASSIGNMENT = new RegExp(TYPES + VARIABLE + MEMBERS + MORE_VARIABLES + EQUALS, "y");

/** `$x = npm install y` runs npm. In `$a = $b = npm ...` the rule applies twice. */
function assignment(reader: Reader): boolean {
  if (!reader.atCommandStart || !/[$[]/.test(reader.char)) return false;
  const [all, name] = reader.match(ASSIGNMENT) ?? [];
  if (all === undefined || name === undefined) return false;
  reader.segment.assigns.push(name.replace(/[{}]/g, ""));
  reader.skip(all.length);
  return true;
}

/** `@{ a = npm install x }` runs npm: what follows the `=` is a command of its own. */
function hashtableValue(reader: Reader): boolean {
  if (reader.char !== "=" || reader.openBraces.at(-1) !== "@{") return false;
  if (reader.segment.words.length + (reader.inWord ? 1 : 0) > 1) return false;
  reader.takeOperator("=");
  return true;
}

/** `` `x `` is a literal x. An escaped space or newline is part of a word, but does not start one. */
function backtick(reader: Reader): boolean {
  if (reader.char !== "`") return false;
  if (!reader.inWord && (reader.next === "" || SPACE.test(reader.next))) {
    reader.skip(2);
  } else {
    if (/^[-\u2013-\u2015]/.test(reader.rawWord)) reader.problems.push("a backtick inside an option");
    reader.word.quoted = true;
    takeEscape(reader);
  }
  return true;
}

const UNICODE_ESCAPE = /`u\{([0-9a-fA-F]{1,6})\}/y;
const CONTROL_CHARACTERS: Record<string, string> = { n: "\n", r: "\r", t: "\t", v: "\v", f: "\f" };

/** `` `n `` is a newline, `` `u{6e} `` is `n`, and `` `$ `` is a plain `$`. */
function takeEscape(reader: Reader): void {
  const [all, code] = reader.match(UNICODE_ESCAPE) ?? [];
  const codePoint = Number.parseInt(code ?? "", 16);
  if (all !== undefined && codePoint <= 0x10ffff) reader.take(all.length, String.fromCodePoint(codePoint));
  else reader.take(2, CONTROL_CHARACTERS[reader.next] ?? reader.next);
}

const HERE_STRING_START = /@['"\u2018-\u201e](?:(?![\r\n\ufeff])[\s\u0085])*(?=[\r\n])/y;
const SINGLE_HERE_STRING_END = /(?:\r\n?|\n)['\u2018\u2019\u201a\u201b]@/y;
const DOUBLE_HERE_STRING_END = /(?:\r\n?|\n)["\u201c\u201d\u201e]@/y;

/**
 * `@'<newline>it's text<newline>'@`: quotes inside are plain text, and only a line that starts with
 * `'@` ends it. With double quotes, the `$(...)` inside runs.
 */
function hereString(reader: Reader): boolean {
  const start = reader.char === "@" && reader.match(HERE_STRING_START);
  if (!start) return false;
  // `a@'` is a word and a string, but in `a,@'` or `'a'+@'` a here-string starts
  if (reader.inWord) reader.problems.push("a here-string in the middle of a word");
  const literal = SINGLE_QUOTE.test(reader.next);
  const end = literal ? SINGLE_HERE_STRING_END : DOUBLE_HERE_STRING_END;
  const rules = literal ? [] : reader.segment.called ? INSIDE_TEXT : INSIDE_VALUE;
  reader.word.quoted = true;
  reader.take(start[0].length, "");
  if (!reader.match(end)) reader.take(reader.lookingAt("\r\n") ? 2 : 1, "");
  while (!reader.atEnd) {
    const closing = reader.match(end);
    if (closing) {
      reader.skip(closing[0].length);
      return true;
    }
    reader.readWith(rules);
  }
  reader.problems.push("unterminated here-string");
  return true;
}

/** `'it''s'`: two quotes are one, and nothing else is special. */
function singleQuotes(reader: Reader): boolean {
  return takeQuoted(reader, SINGLE_QUOTE, []);
}

/** `"..."`: two quotes are one, and variables, `$(...)` and backticks keep their meaning. */
function doubleQuotes(reader: Reader): boolean {
  return takeQuoted(reader, DOUBLE_QUOTE, INSIDE_TEXT);
}

function takeQuoted(reader: Reader, quote: RegExp, rules: Rule[]): boolean {
  if (!quote.test(reader.char)) return false;
  const isWholeWord = !reader.inWord;
  const plainQuote = quote === SINGLE_QUOTE ? "'" : '"';
  reader.word.quoted = true;
  reader.take(1, "");
  while (!reader.atEnd) {
    if (!quote.test(reader.char)) {
      reader.readWith(rules);
    } else if (quote.test(reader.next)) {
      reader.take(2, plainQuote);
    } else {
      reader.skip(1);
      if (isWholeWord) checkAfterString(reader);
      return true;
    }
  }
  reader.problems.push("unterminated quote");
  return true;
}

/** `& 'npm'install x` runs `npm install x`: a string that starts a word is the whole word. */
function checkAfterString(reader: Reader): void {
  const isExpression = reader.segment.words.length === 0 && !reader.segment.called;
  const joined = isExpression ? /[\w'"\u2018-\u201e$`\\/~@]/ : /[^\s;|&(){}<>,.[:#]/;
  if (joined.test(reader.char)) reader.problems.push("a string and the text after it are two words");
}

/** `$x` inside a text. */
function variableInText(reader: Reader): boolean {
  if (reader.char !== "$") return false;
  if (/[\w:?$^]/.test(reader.next)) reader.word.dynamic = true;
  reader.take(1);
  return true;
}

function backtickInText(reader: Reader): boolean {
  if (reader.char !== "`") return false;
  takeEscape(reader);
  return true;
}

/** The rules between double quotes. */
const INSIDE_TEXT: Rule[] = [backtickInText, subexpression, variableInBraces, variableInText];
/** A here-string is a message or a file, unless it is called: a `$x` in it does not hide a program. */
const INSIDE_VALUE: Rule[] = [backtickInText, subexpression, variableInBraces];

/** `$(...)`. In `& $(Get-Command npm)` it computes the name of the program. */
function subexpression(reader: Reader): boolean {
  if (!reader.lookingAt("$(")) return false;
  if (isProgramName(reader)) reader.segment.dynamicCall = true;
  takeSubstitution(reader);
  return true;
}

/** `${name with spaces}`, also between quotes: a quote in the name does not end the text. */
function variableInBraces(reader: Reader): boolean {
  if (!reader.lookingAt("${")) return false;
  const end = reader.source.indexOf("}", reader.position);
  const name = reader.source.slice(reader.position, end < 0 ? reader.source.length : end + 1);
  if (name.includes("`")) reader.problems.push("a variable name with a backtick");
  reader.word.dynamic = true;
  reader.take(name.length);
  return true;
}

/** `>f`, `2>f`, `*>f` (all streams) and `2>&1`. */
function redirection(reader: Reader): boolean {
  if (reader.char !== "<" && reader.char !== ">") return false;
  reader.endWordBeforeRedirect(/^(?:\d|\*)$/);
  const op = reader.lookingAt(">>") ? ">>" : reader.char;
  reader.skip(op.length);
  const writes = op !== "<";
  // Only a number is another stream: in `>&npm` the `&` runs npm
  const copiesStream = writes && reader.lookingAt("&") && /\d/.test(reader.next);
  if (copiesStream) reader.skip(1);
  reader.startRedirect({ op, writes, copiesStream });
  return true;
}

/** `& 'npm' install x`: without the `&`, a quoted name is only a text. */
function callOperator(reader: Reader): boolean {
  if (reader.char !== "&" || reader.next === "&") return false;
  if (!reader.atCommandStart || reader.redirectNeedsTarget) return false;
  reader.skip(1);
  reader.segment.called = true;
  return true;
}

/** `. 'npm' install x` runs npm too. `.\npm` is a path, and in `ls .` the point is an argument. */
function dotOperator(reader: Reader): boolean {
  const { segment, word } = reader;
  if (reader.char !== "." || !SPACE.test(reader.next)) return false;
  if (segment.words.length > 0 || word.text !== "") return false;
  reader.take(1);
  reader.dropWord();
  reader.segment.called = true;
  return true;
}

/** The next thing is what `&` or `.` calls. */
function isProgramName(reader: Reader): boolean {
  return reader.segment.called && reader.segment.words.length === 0 && !reader.inWord;
}

const OPERATOR = /&&|\|\||[;|&]/y;

function operator(reader: Reader): boolean {
  const found = reader.match(OPERATOR);
  if (!found) return false;
  reader.takeOperator(found[0]);
  return true;
}

/** `(a)` and `{ a }` hold commands. `function f { ... }` also gives them a name. */
function bracket(reader: Reader): boolean {
  if (!"(){}".includes(reader.char)) return false;
  if (reader.char === "(" && isProgramName(reader)) reader.segment.dynamicCall = true;
  if (reader.char === "{") {
    reader.openBraces.push(reader.rawWord === "@" ? "@{" : "{");
    nameFunction(reader);
  }
  if (reader.char === "}") reader.openBraces.pop();
  reader.takeOperator(reader.char);
  return true;
}

function nameFunction(reader: Reader): void {
  reader.endWord();
  const [keyword, name] = reader.segment.words;
  if (!name || !/^(?:function|filter)$/i.test(keyword?.text ?? "")) return;
  reader.functions.push(name.text.replace(/^\w+:/, "")); // `function global:f`
  reader.segment.words = [];
}

/** `$x`, or `@options`, which puts a list of options in the command. */
function variable(reader: Reader): boolean {
  const isList = reader.char === "@" && !reader.inWord && /\w/.test(reader.next);
  if (reader.char !== "$" && !isList) return false;
  reader.word.dynamic = true;
  reader.take(1);
  return true;
}

function wildcard(reader: Reader): boolean {
  if (!"*?[".includes(reader.char)) return false;
  reader.word.glob = true;
  reader.take(1);
  return true;
}

/** A long dash can start an option: `—global` is `-global`. */
function dash(reader: Reader): boolean {
  if (reader.inWord || !/[\u2013-\u2015]/.test(reader.char)) return false;
  reader.take(1, "-");
  return true;
}

/** PowerShell reads a zero-width space or a byte order mark as a letter. Nobody writes one on purpose. */
function invisibleCharacter(reader: Reader): boolean {
  if (!/[\u200b\ufeff]/.test(reader.char)) return false;
  reader.problems.push("an invisible character");
  reader.take(1);
  return true;
}
