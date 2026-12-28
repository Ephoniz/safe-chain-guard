import type { Reader, Shell } from "./reader.ts";
import { findSubstitutions, takeSubstitution } from "./substitution.ts";

/**
 * PowerShell, checked with version 7.4. A backtick escapes, not a backslash. It also takes the curly
 * quotes, long dashes and special spaces of a word processor for the plain ones.
 */
export const powershell: Shell = {
  rules: [
    newline, // before space: a newline is one too
    space,
    blockComment, // before redirection: `<#` starts with one
    comment,
    assignment, // before variable: it starts with one
    backtick,
    hereString, // before variable: `@` also starts one
    singleQuotes,
    doubleQuotes,
    subexpression, // before variable: `$(` is not one
    redirection,
    callOperator, // before operator: `&` can be both
    dotOperator,
    operator,
    variableInBraces, // before bracket: `${a b}` is one word
    bracket,
    variable,
    wildcard,
    dash,
  ],
  finishWord(word, reader) {
    if (word.raw === "--%") reader.problems.push("'--%' changes how the rest of the line is read");
  },
};

/**
 * PowerShell splits words at Unicode spaces and at the next-line mark (U+0085). It does not at the
 * zero-width space and the byte order mark; here those two split as well.
 */
const SPACE = /[\s\u0085\u200b\ufeff]/;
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

/** `<# ... #>` */
function blockComment(reader: Reader): boolean {
  if (!reader.lookingAt("<#")) return false;
  const end = reader.findClosing("#>", reader.position + 2, "unterminated comment");
  reader.endWord();
  reader.skipTo(end + 2);
  return true;
}

/** `# ...`, but not `a#b`. */
function comment(reader: Reader): boolean {
  if (reader.char !== "#" || reader.inWord) return false;
  reader.skipToLineEnd();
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

/** `` `x `` is a literal x. An escaped space or newline is part of a word, but does not start one. */
function backtick(reader: Reader): boolean {
  if (reader.char !== "`") return false;
  const { next } = reader;
  if (!reader.inWord && (next === "" || SPACE.test(next))) {
    reader.skip(2);
  } else {
    reader.word.quoted = true;
    reader.take(2, next);
  }
  return true;
}

const HERE_STRING_START = /^@['"\u2018-\u201e][ \t]*\r?\n/;
/** With more spaces than this before the newline, it is not seen as a here-string. */
const LONGEST_HERE_STRING_START = 80;

/**
 * `@'<newline>it's text<newline>'@`: quotes inside are plain text, and only a line that starts with
 * `'@` ends it. With double quotes, the `$(...)` inside runs.
 */
function hereString(reader: Reader): boolean {
  const { source, position, segment, word } = reader;
  if (reader.char !== "@" || reader.inWord) return false;
  const [start] = HERE_STRING_START.exec(source.slice(position, position + LONGEST_HERE_STRING_START)) ?? [];
  if (start === undefined) return false;

  const literal = SINGLE_QUOTE.test(reader.next);
  const bodyStart = position + start.length;
  const end = literal ? /\n['\u2018\u2019\u201a\u201b]@/g : /\n["\u201c\u201d\u201e]@/g;
  end.lastIndex = bodyStart - 1; // an empty body: the first newline is also the last one
  const closing = end.exec(source);
  if (!closing) reader.problems.push("unterminated here-string");
  const bodyEnd = closing ? closing.index : source.length;
  const body = source.slice(bodyStart, bodyEnd);
  if (!literal && body.includes("$(")) {
    word.dynamic = true;
    const quoted = `"${body.replace(/["`\u201c-\u201e]/g, " ")}"`;
    segment.substitutions.push(...findSubstitutions(quoted, powershell));
  }
  word.quoted = true;
  reader.takeTo(bodyEnd + 3, body);
  return true;
}

/** `'it''s'`: two quotes are one, and nothing else is special. */
function singleQuotes(reader: Reader): boolean {
  if (!SINGLE_QUOTE.test(reader.char)) return false;
  reader.word.quoted = true;
  reader.take(1, "");
  while (!reader.atEnd) {
    if (!SINGLE_QUOTE.test(reader.char)) {
      reader.take(1);
    } else if (SINGLE_QUOTE.test(reader.next)) {
      reader.take(2, "'");
    } else {
      reader.skip(1);
      return true;
    }
  }
  reader.problems.push("unterminated quote");
  return true;
}

/** `"..."`: two quotes are one, and variables, `$(...)` and backticks keep their meaning. */
function doubleQuotes(reader: Reader): boolean {
  if (!DOUBLE_QUOTE.test(reader.char)) return false;
  reader.word.quoted = true;
  reader.take(1, "");
  while (!reader.atEnd) {
    if (DOUBLE_QUOTE.test(reader.char)) {
      if (!DOUBLE_QUOTE.test(reader.next)) {
        reader.skip(1);
        return true;
      }
      reader.take(2, '"');
    } else if (reader.char === "`") {
      reader.take(2, reader.next);
    } else if (!subexpression(reader)) {
      if (reader.char === "$" && /[\w{:?$^]/.test(reader.next)) reader.word.dynamic = true;
      reader.take(1);
    }
  }
  reader.problems.push("unterminated quote");
  return true;
}

/** `$(...)` */
function subexpression(reader: Reader): boolean {
  if (!reader.lookingAt("$(")) return false;
  takeSubstitution(reader, skipQuoted);
  return true;
}

/** Index after `` `x ``, `'...'` or `"..."`, or `index` itself if there is none. */
function skipQuoted(source: string, index: number): number {
  const char = source.charAt(index);
  if (char === "`") return index + 2;
  const quote = [SINGLE_QUOTE, DOUBLE_QUOTE].find((kind) => kind.test(char));
  if (!quote) return index;
  let i = index + 1;
  while (i < source.length && !quote.test(source.charAt(i))) {
    i += quote === DOUBLE_QUOTE && source[i] === "`" ? 2 : 1;
  }
  return i + 1;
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
  startCall(reader);
  return true;
}

/** `. 'npm' install x` runs npm too. `.\npm` is a path, and in `ls .` the point is an argument. */
function dotOperator(reader: Reader): boolean {
  const { segment, word } = reader;
  if (reader.char !== "." || !SPACE.test(reader.next)) return false;
  if (segment.words.length > 0 || word.text !== "") return false;
  reader.take(1);
  reader.dropWord();
  startCall(reader);
  return true;
}

/** The next word is a program. In `& (Get-Command npm)` its name is computed. */
function startCall(reader: Reader): void {
  reader.segment.called = true;
  while (reader.char !== "\n" && SPACE.test(reader.char)) reader.skip(1);
  if (reader.char === "(" || reader.lookingAt("$(")) reader.segment.dynamicCall = true;
}

const OPERATOR = /&&|\|\||[;|&]/y;

function operator(reader: Reader): boolean {
  const found = reader.match(OPERATOR);
  if (!found) return false;
  reader.takeOperator(found[0]);
  return true;
}

/** `${name with spaces}`. The `$` was read before. */
function variableInBraces(reader: Reader): boolean {
  if (reader.char !== "{" || !reader.inWord || !reader.word.text.endsWith("$")) return false;
  const end = reader.source.indexOf("}", reader.position);
  reader.word.dynamic = true;
  reader.takeTo(end < 0 ? reader.source.length : end + 1);
  return true;
}

/** `(a)` and `{ a }` hold commands. `function f { ... }` also gives them a name. */
function bracket(reader: Reader): boolean {
  if (!"(){}".includes(reader.char)) return false;
  const [keyword, name] = reader.segment.words;
  if (reader.char === "{" && name && /^(?:function|filter)$/i.test(keyword?.text ?? "")) {
    reader.functions.push(name.text.replace(/^\w+:/, "")); // `function global:f`
    reader.segment.words = [];
  }
  reader.takeOperator(reader.char);
  return true;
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
