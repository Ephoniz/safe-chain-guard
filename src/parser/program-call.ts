/** Finds the program of a segment: `sudo -E env A=1 nice npm i x` runs `npm`. */
import type { Dialect, Segment, Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
import { type KnownOptions, launcher } from "./launchers.ts";
import { hasPath, isComputed, isPythonBinary, normalizeExecutableName } from "./names.ts";
import { KEYWORDS, set } from "./programs.ts";
import { isSafeChainProgram, type SafeChainFolders } from "./safe-chain-folders.ts";

export interface Assignment {
  name: string;
  value: string;
}

/** What can stand before a program. `other`: shell keywords, and programs such as `env` and `nice`. */
type Prefix = "sudo" | "command" | "corepack" | "safe-chain" | "other";

/** One segment, split into the program, its arguments, and what stands before it. */
export interface ProgramCall {
  segment: Segment;
  dialect: Dialect;
  /** Variables set only for this call: `A=1 npm i x`. */
  env: Assignment[];
  /** The kinds of prefix before the program. Empty for a bare `npm i x`. */
  via: ReadonlySet<Prefix>;
  /** Null when the segment starts no program: `A=1`, `fi`. */
  program: Word | null;
  /** Normalized name of the program: `npm` for `C:\x\NPM.cmd`. Empty without a program. */
  name: string;
  args: Word[];
  argTexts: string[];
}

export type StartedCall = ProgramCall & { program: Word };

export function startsProgram(call: ProgramCall): call is StartedCall {
  return call.program !== null;
}

/**
 * PowerShell runs a text or a variable only after `&` or `.`. Without one, this is an expression. The
 * exception is `"C:\x\npm.cmd" install`: that runs in cmd.exe, and an agent may use that instead.
 */
export function isExpression({ segment, dialect, via, program, name, args }: StartedCall): boolean {
  // In `return & $p install x` the lexer takes the `&` for an operator
  const isCalled = segment.called || segment.precedingOperator === "&";
  if (dialect !== "powershell" || isCalled || via.size > 0) return false;
  if (ALL_PACKAGE_MANAGERS.has(name) && args.length > 0) return false;
  // In `$x.'a' = npm install x` the lexer does not see the assignment, and what follows it runs
  const start = afterAssignment([program, ...args]) ?? program.raw;
  return EXPRESSION_START.test(start) || OPERATOR.test(start);
}

/** The first word after the `=`, or null when nothing is assigned. */
function afterAssignment(words: Word[]): string | null {
  const at = words.findIndex(({ raw }) => ASSIGNS.test(raw));
  if (at < 0) return null;
  return words[at]?.raw.replace(ASSIGNS, "") || (words[at + 1]?.raw ?? "");
}

/** `$x`, `'text'`, `@"`, `[IO.File]::ReadAllText`. But `[Diagnostics.Process]::Start` runs a program. */
const EXPRESSION_START = /^(?:\$|@?["'\u2018-\u201e]|\[[\w.]+\](?!::Start\b))/i;
/** A `=` outside quotes that is not part of `==` or `>=` */
const ASSIGNS = /^(?:[^'"=<>!]|'[^']*'|"[^"]*")*=(?!=)/;
/** What stands after the parentheses in `(Get-Content x) -match 'y'` */
const OPERATOR = /^-[ci]?(?:not)?(?:match|like|contains|eq|ne|replace|split|join|and|or)$/i;

/** Nothing stands before the program, and its name is written in the usual way. */
export function isUnprefixed({ program, env, via }: StartedCall): boolean {
  return env.length === 0 && via.size === 0 && program.raw === program.text && !hasPath(program.text);
}

/** `\npm` in a POSIX shell: runs npm without its shell function or alias. */
export function isAliasEscape({ dialect, program }: StartedCall): boolean {
  return dialect === "bash" && program.raw === `\\${program.text}`;
}

/** A package manager with quotes or escapes in the middle: `n''pm`. Nobody writes that by accident. */
export function isDisguisedManager(call: StartedCall): boolean {
  const { name, program } = call;
  const isManager = ALL_PACKAGE_MANAGERS.has(name) || name === "corepack" || isPythonBinary(name);
  if (!isManager || hasPath(program.text) || isAliasEscape(call)) return false;
  return ![program.text, `"${program.text}"`, `'${program.text}'`].includes(program.raw);
}

/** `||` is not a pipe. */
export function readsPipe({ precedingOperator }: Segment): boolean {
  return precedingOperator === "|" || precedingOperator === "|&";
}

export function parseAssignment(text: string): Assignment | null {
  const [, name, value] = /^([A-Za-z_][A-Za-z0-9_]*)\+?=([\s\S]*)$/.exec(text) ?? [];
  return name !== undefined && value !== undefined ? { name, value } : null;
}

export function readCall(segment: Segment, dialect: Dialect, folders: SafeChainFolders): ProgramCall {
  const { words } = segment;
  const env: Assignment[] = [];
  const via = new Set<Prefix>();
  let at = 0;
  let assignmentsAllowed = dialect === "bash";
  for (let word = words[at]; word; word = words[at]) {
    // A quoted name (`"A"=1`) is not an assignment, so the text as written has to look like one too
    const assignment = assignmentsAllowed && parseAssignment(word.raw) ? parseAssignment(word.text) : null;
    if (assignment) {
      env.push(assignment);
      at++;
      continue;
    }
    const skipped = skipKeyword(words, at, dialect) ?? skipPrefixProgram(words, at, dialect, folders);
    if (!skipped) break;
    via.add(skipped.prefix);
    env.push(...(skipped.env ?? []));
    assignmentsAllowed = skipped.assignmentsAllowed ?? assignmentsAllowed;
    at = skipped.next;
  }
  const program = words[at] ?? null;
  const args = words.slice(at + 1);
  return {
    segment,
    dialect,
    env,
    via,
    program,
    name: program ? normalizeExecutableName(program.text) : "",
    args,
    argTexts: args.map((arg) => arg.text),
  };
}

interface Skipped {
  prefix: Prefix;
  /** Index of the first word after the prefix and its options. */
  next: number;
  env?: Assignment[];
  /** Whether `A=1` can follow. Left out when the prefix does not change that. */
  assignmentsAllowed?: boolean;
}

const textAt = (words: Word[], index: number): string => words[index]?.text ?? "";

/** Index of the first word from `start` that is not an option. */
function afterOptions(words: Word[], start: number, withValue?: ReadonlySet<string>): number {
  let at = start;
  while (textAt(words, at).startsWith("-")) at += withValue?.has(textAt(words, at)) ? 2 : 1;
  return at;
}

function skipKeyword(words: Word[], at: number, dialect: Dialect): Skipped | null {
  const word = words[at];
  if (!word || word.raw !== word.text || isComputed(word)) return null;
  const keyword = word.text.toLowerCase();
  if (!KEYWORDS[dialect].has(keyword)) return null;
  const hasOption = keyword === "time" && textAt(words, at + 1) === "-p";
  return { prefix: "other", next: at + (hasOption ? 2 : 1) };
}

/** Skips a program that only starts the next one. Null when the word at `at` is not one of those. */
function skipPrefixProgram(
  words: Word[],
  at: number,
  dialect: Dialect,
  folders: SafeChainFolders,
): Skipped | null {
  const word = words[at];
  if (!word || isComputed(word)) return null;
  if (isSafeChainProgram(word.text, folders)) return skipSafeChain(words, at);
  if (hasPath(word.text)) return null;
  const name = word.text.toLowerCase();
  if (name === "sudo" || name === "doas") return skipSudo(words, at);
  if (name === "corepack") return skipCorepack(words, at);
  if (name === "command") return skipCommand(words, at);
  return dialect === "cmd" ? null : skipLauncher(name, words, at);
}

const SUDO_OPTIONS_WITH_VALUE = set("-u -g -p -C -T -R -D -h -r");

function skipSudo(words: Word[], at: number): Skipped {
  const next = afterOptions(words, at + 1, SUDO_OPTIONS_WITH_VALUE);
  return { prefix: "sudo", next, assignmentsAllowed: true };
}

/** `corepack pnpm add x` runs pnpm. `corepack enable` is a command of corepack itself. */
function skipCorepack(words: Word[], at: number): Skipped | null {
  const next = afterOptions(words, at + 1);
  if (!ALL_PACKAGE_MANAGERS.has(normalizeExecutableName(textAt(words, next)))) return null;
  return { prefix: "corepack", next, assignmentsAllowed: false };
}

/** `safe-chain npm i x` runs npm. `safe-chain setup` is a command of Safe Chain itself. */
function skipSafeChain(words: Word[], at: number): Skipped | null {
  const next = afterOptions(words, at + 1);
  const name = normalizeExecutableName(textAt(words, next));
  if (!ALL_PACKAGE_MANAGERS.has(name) && !isPythonBinary(name)) return null;
  return { prefix: "safe-chain", next, assignmentsAllowed: false };
}

/** `command npm` runs npm. `command -v npm` only prints where it is. */
function skipCommand(words: Word[], at: number): Skipped | null {
  let next = at + 1;
  if (/^-[vV]$/.test(textAt(words, next))) return null;
  while (/^(?:-p|--)$/.test(textAt(words, next))) next++;
  return { prefix: "command", next, assignmentsAllowed: false };
}

/** `nice -n 5 npm ci` runs npm, and so does `timeout 300 npm ci`. */
function skipLauncher(name: string, words: Word[], at: number): Skipped | null {
  const { isTransparent, options } = launcher(name);
  const next = isTransparent && options ? findProgramAfter(words, at + 1, options) : null;
  if (next === null) return null;
  const env = name === "env" ? readAssignments(words, next) : [];
  return { prefix: "other", next: next + env.length, env, assignmentsAllowed: false };
}

/** The same call, but of the program and the arguments in these words. */
export function callOf(call: StartedCall, [program, ...args]: Word[]): StartedCall | null {
  if (!program) return null;
  const name = normalizeExecutableName(program.text);
  return { ...call, program, name, args, argTexts: args.map((arg) => arg.text) };
}

/** What a launcher starts: `grep x` in `xargs -0 grep x`. Null when that is not certain. */
export function startedBy(call: StartedCall): StartedCall | null {
  const { options } = launcher(call.name);
  const at = options ? findProgramAfter(call.args, 0, options) : null;
  return at === null ? null : callOf(call, call.args.slice(at));
}

/** Index of the program that a launcher starts, or null when an option is not known. */
function findProgramAfter(words: Word[], start: number, options: KnownOptions): number | null {
  let at = start;
  while (textAt(words, at).startsWith("-") && textAt(words, at) !== "--") {
    if (options.withValue?.test(textAt(words, at))) at += 2;
    else if (options.flags?.test(textAt(words, at))) at++;
    else return null; // it may change what the next words mean
  }
  if (textAt(words, at) === "--") at++;
  if (!options.operand) return at;
  return options.operand.test(textAt(words, at)) ? at + 1 : null;
}

function readAssignments(words: Word[], start: number): Assignment[] {
  const found: Assignment[] = [];
  for (let at = start; at < words.length; at++) {
    const assignment = parseAssignment(textAt(words, at));
    if (!assignment) break;
    found.push(assignment);
  }
  return found;
}
