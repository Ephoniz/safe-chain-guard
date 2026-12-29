import { decodeAnsiC } from "./ansi-c.ts";
import { Reader, type Rule } from "./reader.ts";
import { takeSubstitution } from "./substitution.ts";

/** What can be inside a word of bash: quotes, escapes and everything that starts with `$`. */

/** `a\ b` is one word. A backslash at the end of a line continues it: `np\<newline>m` is `npm`. */
export function backslash(reader: Reader): boolean {
  if (reader.char !== "\\") return false;
  if (reader.next === "\n") {
    reader.skip(2);
  } else if (reader.lookingAt("\\\r\n")) {
    reader.problems.push("a backslash before a Windows newline");
    reader.skip(3);
  } else {
    if (reader.next === "") reader.problems.push("a backslash at the end");
    reader.word.quoted = true;
    reader.take(2, reader.next);
  }
  return true;
}

/** `'...'`: nothing is special until the next quote. */
export function singleQuotes(reader: Reader): boolean {
  if (reader.char !== "'") return false;
  const end = reader.findClosing("'", reader.position + 1, "unterminated quote");
  reader.word.quoted = true;
  reader.takeTo(end + 1, reader.source.slice(reader.position + 1, end));
  return true;
}

/** `"..."`: only `$`, backticks and some escapes are special. */
export function doubleQuotes(reader: Reader): boolean {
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

/** `$'...'` and `$"..."`, which are only strings outside double quotes. */
export function dollarQuotes(reader: Reader): boolean {
  if (reader.lookingAt("$'")) {
    ansiCString(reader);
    return true;
  }
  if (!reader.lookingAt('$"')) return false;
  reader.skip(1); // a translated string: the same as `"..."`
  return true;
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

/** `$\⏎(npm install x)`: bash first removes a backslash and the newline after it, so this is `$(...)`. */
const SPLIT_DOLLAR = /\$\{?\\\n/y;

/** `$(...)`, `$((...))`, `${...}` or `$x`. */
export function expansion(reader: Reader): boolean {
  if (reader.char !== "$") return false;
  if (reader.match(SPLIT_DOLLAR)) {
    reader.problems.push("a $ expression that is split over two lines");
    reader.word.dynamic = true;
  }
  if (reader.lookingAt("$((")) {
    arithmetic(reader);
  } else if (reader.next === "(") {
    commandSubstitution(reader);
  } else if (reader.next === "{") {
    parameterExpansion(reader);
  } else if (/[A-Za-z0-9_@*#?$!-]/.test(reader.next)) {
    reader.word.dynamic = true;
    reader.take(2);
  } else {
    if (reader.next === "[") reader.problems.push("$[ ] is arithmetic in bash and text in sh");
    reader.take(1);
  }
  return true;
}

/** `$(npm install x)`, and `<(npm install x)`, which is not a redirection but an argument. */
export function commandSubstitution(reader: Reader): void {
  const { segments } = takeSubstitution(reader);
  const words = segments.flatMap((segment) => segment.words.filter((word) => !word.quoted));
  const caseAt = words.findIndex((word) => word.text === "case");
  if (caseAt >= 0 && words.slice(caseAt).some((word) => word.text === "in")) {
    reader.problems.push("the ) of a 'case' can end a $( )");
  }
}

/** In `$((16#ff))` a # is part of a number, but bash takes this one for a comment, also over a `))`. */
const COMMENT_IN_EXPRESSION = /(?:^|[\s;&|()<>])#/;

/** `$((1 << 3))`: an expression. It can hold `$(...)`, but `<<` and `#` mean something else. */
function arithmetic(reader: Reader): void {
  const start = reader.position + 2;
  const inside = new Reader(reader.source, reader.shell, start);
  let innerEnd = 0;
  while (!inside.atEnd && (inside.char !== ")" || inside.openParens > 0)) {
    inside.readWith(INSIDE_ARITHMETIC);
    if (inside.openParens === 0 && innerEnd === 0) innerEnd = inside.position;
  }
  if (inside.atEnd) {
    inside.problems.push("unterminated ( )");
  } else if (inside.position !== innerEnd || !hasPairedParens(reader.source.slice(start, inside.position))) {
    // `$((a); b)` is a substitution that starts with a subshell, at least in bash. To decide, bash
    // counts every parenthesis, also between quotes
    inside.problems.push("$(( without )) is read in two ways");
  }
  if (COMMENT_IN_EXPRESSION.test(reader.source.slice(start, inside.position))) {
    inside.problems.push("a comment inside $(( ))");
  }
  if (inside.position !== innerEnd) {
    inside.segment.substitutions.push(reader.source.slice(start, inside.position));
  }
  takeInside(reader, inside);
}

function hasPairedParens(text: string): boolean {
  let open = 0;
  for (const [paren] of text.matchAll(/[()]/g)) {
    open += paren === "(" ? 1 : -1;
    if (open < 0) return false;
  }
  return open === 0;
}

/** Parentheses in an expression are only counted. */
function parenInArithmetic(reader: Reader): boolean {
  if (reader.char !== "(" && reader.char !== ")") return false;
  reader.openParens += reader.char === "(" ? 1 : -1;
  reader.take(1);
  return true;
}

/** `${a:-$(npm install x)}`: the default value can hold commands. The first plain `}` ends it. */
function parameterExpansion(reader: Reader): void {
  if (reader.match(COMMAND_IN_BRACES)) reader.problems.push("${ } that can run a command");
  const inside = new Reader(reader.source, reader.shell, reader.position + 2);
  while (!inside.atEnd && inside.char !== "}") inside.readWith(INSIDE_BRACES);
  if (inside.atEnd) inside.problems.push("unterminated ${ }");
  const { source } = reader;
  if (
    reader.openExpression?.kind === "arithmetic" &&
    source.slice(reader.position, inside.position).includes(")")
  ) {
    inside.problems.push("a ) in a ${ } can end the (( )) around it");
  }
  if (/^\w+:?[-=+?][\s\S]*[;&|\n]/.test(reader.source.slice(reader.position + 2, inside.position))) {
    inside.problems.push("an operator in a default value, which eval would run");
  }
  takeInside(reader, inside);
}

/** The newest bash, zsh and ksh run `${ npm install x; }`, and zsh evaluates the text in `${(e)a}`. */
const COMMAND_IN_BRACES = /\$\{[\s|(]/y;

/** What `inside` read, and the character that closes it, are part of the current word. */
function takeInside(reader: Reader, inside: Reader): void {
  reader.segment.substitutions.push(...inside.segment.substitutions);
  reader.problems.push(...inside.problems);
  reader.word.dynamic = true;
  reader.takeTo(inside.position + 1);
}

/** Inside `"${a:-'b'}"` some shells see quotes and others text. That matters if something is special. */
function singleQuotesInBraces(reader: Reader): boolean {
  if (reader.char !== "'") return false;
  const end = reader.findClosing("'", reader.position + 1, "unterminated quote");
  const text = reader.source.slice(reader.position + 1, end);
  if (/[}"$`\\]/.test(text)) reader.problems.push("single quotes inside ${ } are read in two ways");
  reader.takeTo(end + 1, text);
  return true;
}

function commandSubstitutionInBraces(reader: Reader): boolean {
  if (!reader.lookingAt("<(") && !reader.lookingAt(">(")) return false;
  commandSubstitution(reader);
  return true;
}

/**
 * The old form of `$(...)`. A backslash inside protects only a backtick, a backslash or a `$`, and
 * between double quotes also a double quote. If that makes a difference, both readings are kept.
 */
export function backticks(reader: Reader): boolean {
  if (reader.char !== "`") return false;
  const { source } = reader;
  let end = reader.position + 1;
  while (end < source.length && source[end] !== "`") end += source[end] === "\\" ? 2 : 1;
  if (end >= source.length) reader.problems.push("unterminated backtick");
  const body = source.slice(reader.position + 1, end);
  const command = body.replace(/\\([`\\$])/g, "$1");
  const commandInQuotes = body.replace(/\\([`\\$"])/g, "$1");
  reader.segment.substitutions.push(command);
  if (commandInQuotes !== command) reader.segment.substitutions.push(commandInQuotes);
  reader.word.dynamic = true;
  reader.takeTo(end + 1);
  return true;
}

/** Also the rules for the body of a heredoc, where a double quote is text. */
export const INSIDE_DOUBLE_QUOTES: Rule[] = [backslashInDoubleQuotes, expansion, backticks];

const INSIDE_ARITHMETIC: Rule[] = [
  backslash,
  singleQuotesInBraces,
  doubleQuotes,
  expansion,
  backticks,
  parenInArithmetic,
];

const INSIDE_BRACES: Rule[] = [
  backslash,
  singleQuotesInBraces,
  doubleQuotes,
  expansion,
  backticks,
  commandSubstitutionInBraces,
];
