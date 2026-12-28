/** Finds the program of a segment: `sudo -E env A=1 nice npm i x` runs `npm`. */
import type { Dialect, Segment, Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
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

/** PowerShell prints a lone `'text'` or `$x`. It does not run it. */
export function isPrintedValue({ segment, dialect, via, program, args }: StartedCall): boolean {
  if (dialect !== "powershell" || segment.called || via.size > 0 || args.length > 0) return false;
  return /^(["'])[^"'$`]*\1$/.test(program.raw) || /^\$\w+$/.test(program.raw);
}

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

/** Programs that start the next one, with the options that are understood. */
const SEEN_THROUGH = new Map<string, { flags?: RegExp; withValue?: RegExp }>([
  ["env", {}],
  ["nohup", {}],
  ["time", { flags: /^-p$/ }],
  ["nice", { flags: /^(?:-\d+|-n\d+|--adjustment=\d+)$/, withValue: /^-n$/ }],
  ["ionice", { flags: /^(?:-t|-[cn]\d)$/, withValue: /^-[cn]$/ }],
  ["stdbuf", { flags: /^-[ioe](?:L|0|\d+[KMG]?)$/ }],
]);

function skipLauncher(name: string, words: Word[], at: number): Skipped | null {
  const options = SEEN_THROUGH.get(name);
  if (!options) return null;
  let next = at + 1;
  while (textAt(words, next).startsWith("-") && textAt(words, next) !== "--") {
    if (options.withValue?.test(textAt(words, next))) next += 2;
    else if (options.flags?.test(textAt(words, next))) next++;
    else return null; // it may change what the next words mean
  }
  if (textAt(words, next) === "--") next++;
  const env = name === "env" ? readAssignments(words, next) : [];
  return { prefix: "other", next: next + env.length, env, assignmentsAllowed: false };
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
