/** Package managers started through Python, Node and other interpreters. */
import { ALL_PACKAGE_MANAGERS, detectSubcommand, PYTHON_MODULE_MANAGERS } from "../tools.ts";
import { codeRunsInstall } from "./code.ts";
import { hasPath, isPythonBinary, normalizeExecutableName } from "./names.ts";
import type { ProgramCall } from "./program-call.ts";
import { INTERPRETERS, set } from "./programs.ts";
import type { WorkBudget } from "./work-budget.ts";

/** It can run code from its arguments, from a pipe or from the keyboard. */
export const runsCode = (name: string): boolean =>
  INTERPRETERS.has(name) || isPythonBinary(name) || name === "bun";

/** `python3` and `node -i`, but not `bun`, which then prints its help. */
export const runsWhatIsTyped = ({ name, argTexts }: ProgramCall): boolean =>
  runsCode(name) && name !== "bun" && argTexts.every((arg) => arg === "-i");

/** `python -c "os.system('npm install x')"`: the code runs an install that no shim sees. */
export function runsInstallFromCode({ name, argTexts, segment }: ProgramCall): boolean {
  if (!runsCode(name)) return false;
  return [...segment.stdin, ...inlineCode(name, argTexts)].some(codeRunsInstall);
}

function codeOption(interpreter: string): RegExp {
  if (isPythonBinary(interpreter)) return /^-[bBdEiIOqsSuvx]*c$/;
  if (interpreter === "php") return /^-r$/;
  return /^(?:-[a-zA-Z]*[ep]|--eval|--print|eval)$/;
}

function inlineCode(interpreter: string, args: string[]): string[] {
  const option = codeOption(interpreter);
  const code: string[] = [];
  for (const [at, arg] of args.entries()) {
    const next = args[at + 1];
    if (next !== undefined && option.test(arg)) code.push(next);
    const [, attached] = /^(?:--eval|--print|-e|-c)=?([\s\S]+)$/.exec(arg) ?? [];
    if (attached !== undefined && /[\s(]/.test(attached)) code.push(attached);
  }
  return code;
}

/** The first thing Python runs. Its own options end there: the rest belongs to the module or script. */
export type PythonTarget = { module: string; args: string[] } | { script: string; args: string[] };

const PYTHON_OPTIONS_WITH_VALUE = set("-W -X -Q --check-hash-based-pycs");

/** Null when Python runs inline code, or nothing. */
export function findPythonTarget(args: string[]): PythonTarget | null {
  for (let at = 0; at < args.length; at++) {
    const arg = args[at] ?? "";
    if (PYTHON_OPTIONS_WITH_VALUE.has(arg)) {
      at++;
      continue;
    }
    // Short options can be joined, with the value attached: `-Im pip`, `-mpip`
    const [, option, attached] = /^-[bBdEhiIOPqsSuvVx]*([mc])([\s\S]*)$/.exec(arg) ?? [];
    if (option === "c") return null;
    if (option === "m") {
      return attached
        ? { module: attached, args: args.slice(at + 1) }
        : { module: args[at + 1] ?? "", args: args.slice(at + 2) };
    }
    if (!arg.startsWith("-")) return { script: arg, args: args.slice(at + 1) };
  }
  return null;
}

/** A package manager that is started as a file, so that no shim sees it. */
export interface EntryPoint {
  tool: string;
  subcommand: string;
  reason: string;
}

/** `python /usr/bin/pip install x`: a package manager as the script. */
export function findPythonEntryPoint(script: string, args: string[]): EntryPoint | null {
  const tool = normalizeExecutableName(script);
  if (!hasPath(script) || !PYTHON_MODULE_MANAGERS.has(tool)) return null;
  const subcommand = detectSubcommand(tool, args);
  const reason = `Running '${script}' through Python bypasses Safe Chain shims.`;
  return subcommand ? { tool, subcommand, reason } : null;
}

const NODE_OPTIONS_WITH_VALUE = set("-r --require --import --loader -C --conditions --env-file");

function isManagerFile(text: string, tool: string): boolean {
  const isManager = ALL_PACKAGE_MANAGERS.has(tool) || tool === "corepack";
  return isManager && (hasPath(text) || /\.[cm]?js$/i.test(text));
}

/** `node /usr/lib/npm-cli.js install x`: the package manager without its shim. */
export function findNodeEntryPoint(args: string[], budget: WorkBudget): EntryPoint | null {
  for (const [at, arg] of args.entries()) {
    const tool = normalizeExecutableName(arg);
    if (isManagerFile(arg, tool)) {
      budget.spendOnSubcommand(args.length - at);
      const reason = `Invoking '${arg}' directly via Node bypasses Safe Chain shims.`;
      const rest = args.slice(at + 1);
      if (tool === "corepack") return { tool: "npm", subcommand: rest.join(" "), reason };
      const subcommand = detectSubcommand(tool, rest);
      if (subcommand) return { tool, subcommand, reason };
    }
    const isOption = arg.startsWith("-") || NODE_OPTIONS_WITH_VALUE.has(args[at - 1] ?? "");
    if (!isOption) return null;
  }
  return null;
}
