/** Package managers started through Python, Node and other interpreters. */
import { detectSubcommand, PYTHON_MODULE_MANAGERS } from "../tools.ts";
import { hasPath, isPythonBinary, MANAGER_NAMES, normalizeExecutableName } from "./names.ts";
import type { ProgramCall } from "./program-call.ts";
import { INTERPRETERS, set } from "./programs.ts";

const INSTALL_WORDS = "install|i|add|ci|exec|x|dlx|update|upgrade|download|sync|create|run";
/** `npm install` inside source code, also as `'npm', ['install'`. */
const CODE_RUNS_INSTALL = new RegExp(
  [
    String.raw`(?:^|[^\w-])(?:${MANAGER_NAMES})["'\s,\[\](]{1,12}`,
    String.raw`(?:-[\w-]{1,30}["'\s,]{1,12}){0,4}`, // options, such as `-g`
    String.raw`(?:${INSTALL_WORDS})(?![\w-])`,
  ].join(""),
  "i",
);

/** `python -c "os.system('npm install x')"`: the code runs an install that no shim sees. */
export function runsInstallFromCode({ name, argTexts, segment }: ProgramCall): boolean {
  if (!INTERPRETERS.has(name) && !isPythonBinary(name) && name !== "bun") return false;
  return [...segment.stdin, ...inlineCode(name, argTexts)].some((code) => CODE_RUNS_INSTALL.test(code));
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

/** `python /usr/bin/pip install x`: a package manager as the script. */
export function isManagerScript(script: string, args: string[]): boolean {
  const tool = normalizeExecutableName(script);
  return hasPath(script) && PYTHON_MODULE_MANAGERS.has(tool) && detectSubcommand(tool, args) !== null;
}

const ENTRY_POINT =
  /(?:^|[\\/])(?:npm-cli|npx-cli|pnpm|pnpx|yarn(?:pkg)?|yarn-[\w.-]+|corepack|npm|npx)(?:\.c?m?js)?$/i;
const NODE_OPTIONS_WITH_VALUE = set("-r --require --import --loader -C --conditions --env-file");

/** `node /usr/lib/npm-cli.js install x`: the package manager without its shim. */
export function findNodeEntryPoint(args: string[]): { tool: string; reason: string } | null {
  for (const [at, arg] of args.entries()) {
    const tool = normalizeExecutableName(arg);
    if (ENTRY_POINT.test(arg) && (hasPath(arg) || /\.[cm]?js$/i.test(arg))) {
      const reason = `Invoking '${arg}' directly via Node bypasses Safe Chain shims.`;
      if (tool === "corepack") return { tool: "npm", reason };
      if (detectSubcommand(tool, args.slice(at + 1))) return { tool, reason };
    }
    const isOption = arg.startsWith("-") || NODE_OPTIONS_WITH_VALUE.has(args[at - 1] ?? "");
    if (!isOption) return null;
  }
  return null;
}
