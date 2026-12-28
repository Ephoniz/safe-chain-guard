import { takeHeredocBodies, takeHeredocStart } from "./bash-heredoc.ts";
import {
  backslash,
  backticks,
  commandSubstitution,
  dollarQuotes,
  doubleQuotes,
  expansion,
  INSIDE_DOUBLE_QUOTES,
  singleQuotes,
} from "./bash-words.ts";
import { newSegment, type Reader, type Shell } from "./reader.ts";
import { findSubstitutions } from "./substitution.ts";
import type { Word } from "./types.ts";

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
    dollarQuotes, // before expansion: `$` starts both
    expansion,
    backticks,
    redirection,
    redirectionOfBothStreams, // before operator: `&>` starts with one
    operator,
    functionDefinition, // before openParen: `()` starts with one
    openParen,
    closeParen,
    brace,
    wildcard,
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
  const { words } = reader.segment;
  reader.takeOperator("\n", isWindowsNewline ? 2 : 1);
  noteOpenIndex(words, reader);
  const bodies = takeHeredocBodies(reader);
  for (const body of reader.isInside ? [] : bodies) {
    for (const command of findSubstitutions(body, reader, INSIDE_DOUBLE_QUOTES)) {
      reader.segments.push({ ...newSegment(""), raw: command, substitutions: [command] });
    }
  }
  reader.startSegment();
  return true;
}

const OPEN_INDEX = /^\w+\[[^\]]*$/;

/** In `a[1 # ]= npm install x`, the spaces, comments and newlines belong to the index of the array. */
function noteOpenIndex(words: Word[], reader: Reader): void {
  if (words.some(({ raw }) => OPEN_INDEX.test(raw))) reader.problems.push("the open index of an array");
}

/** `# ...`, but not `a#b`. */
function comment(reader: Reader): boolean {
  if (reader.char !== "#" || reader.inWord) return false;
  const newline = reader.source.indexOf("\n", reader.position);
  const end = newline < 0 ? reader.source.length : newline;
  // bash 3.2, the one that comes with macOS, ends a `$(...)` at a `)` in a comment
  if (reader.isInside && /^[^(]*\)/.test(reader.source.slice(reader.position, end))) {
    reader.problems.push("a ) in a comment inside $( )");
  }
  if (reader.openExpression?.kind === "arithmetic") reader.problems.push("a # inside (( ))");
  noteOpenIndex(reader.segment.words, reader);
  reader.skipTo(end);
  return true;
}

const REDIRECTION = /<<<|>>|>\||>&|<>|<&|>|</y;

/** `>f`, `2>&1`, `{fd}>f`, `<<E`, `<<<x`, and `<(...)`, which is not a redirection but an argument. */
function redirection(reader: Reader): boolean {
  if (reader.char !== "<" && reader.char !== ">") return false;
  if (reader.next === "(") {
    commandSubstitution(reader);
    return true;
  }
  checkArray(reader);
  reader.endWordBeforeRedirect(/^(?:\d+|\{\w+\})$/);
  if (reader.lookingAt("<<") && !reader.lookingAt("<<<")) {
    if (reader.openExpression) {
      reader.problems.push("<< inside (( )) is a heredoc only in sh");
      reader.skip(2);
    } else {
      takeHeredocStart(reader);
    }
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

const OPERATOR = /&&|\|\||\|&|;;|[;|&]/y;

function operator(reader: Reader): boolean {
  const found = reader.match(OPERATOR);
  if (!found) return false;
  checkArray(reader);
  reader.takeOperator(found[0]);
  return true;
}

/** `a=(b; c)` is an error, after which bash goes on with the next line, even in the middle of a text. */
function checkArray(reader: Reader): void {
  if (reader.openExpression?.kind === "array") reader.problems.push("an operator inside a=( )");
}

const EMPTY_PARENS = /\(\s*\)/y;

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
  const parensBefore = reader.openParens;
  if (/^\w+\+?=$/.test(reader.rawWord)) reader.openExpression ??= { kind: "array", parensBefore };
  else if (reader.next === "(") reader.openExpression ??= { kind: "arithmetic", parensBefore };
  if (reader.inWord) reader.word.glob = true;
  reader.takeOperator("(");
  return true;
}

function closeParen(reader: Reader): boolean {
  if (reader.char !== ")") return false;
  reader.takeOperator(")");
  if (reader.openExpression?.parensBefore === reader.openParens) reader.openExpression = null;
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

/** `{a,b}` and `{1..9}` become several words. */
function hasBraceExpansion(raw: string): boolean {
  const startsQuoted = /^\$?["']/.test(raw);
  const groups = raw.match(/\{[^{}]*\}/g) ?? [];
  return !startsQuoted && groups.some((group) => /,|\.\./.test(group));
}
