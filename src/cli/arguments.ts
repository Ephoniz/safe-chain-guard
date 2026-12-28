import { HARNESSES } from "../installer/agents.ts";
import type { EnforcementMode, HarnessKind, ShellFlavor } from "../types.ts";

/** Something the user can correct: they see the message, and the program ends with code 1. */
export class UsageError extends Error {}

const FLAGS_WITH_VALUE = ["--mode", "--harness", "--shell"];
const SHELL_NAMES = new Map<string, ShellFlavor>([
  ["powershell", "powershell"],
  ["pwsh", "powershell"],
  ["bash", "bash"],
  ["sh", "bash"],
  ["posix", "bash"],
]);

/** Accepts `--flag value` and `--flag=value`. */
export function flagValue(args: string[], flag: string): string | undefined {
  const index = args.indexOf(flag);
  const next = index >= 0 ? args[index + 1] : undefined;
  if (next && !next.startsWith("-")) return next;
  const prefix = `${flag}=`;
  return args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);
}

export function parseMode(args: string[]): EnforcementMode {
  const mode = (flagValue(args, "--mode") || process.env.SAFE_CHAIN_GUARD_MODE || "hybrid").toLowerCase();
  // After a typo the hook still has to work, but not in a weaker mode than the user wanted
  return mode === "strict" || mode === "hybrid" ? mode : "safe";
}

export function parseHarness(args: string[]): HarnessKind | undefined {
  const name = flagValue(args, "--harness")?.toLowerCase();
  return HARNESSES.find((harness) => harness === name);
}

export function parseShell(args: string[]): ShellFlavor | undefined {
  const name = flagValue(args, "--shell") ?? process.env.SAFE_CHAIN_GUARD_SHELL ?? "";
  return SHELL_NAMES.get(name.toLowerCase());
}

/** The agents that `install` and `uninstall` were asked for. */
export function parseTargets(args: string[]): HarnessKind[] {
  const targets = HARNESSES.filter((harness) => args.includes("--all") || args.includes(`--${harness}`));
  if (targets.length === 0) {
    throw new UsageError("Specify at least one target: --antigravity, --claude, --codex, or --all");
  }
  return targets;
}

/** `--dryrun` must not install for real, so everything that `install` and `uninstall` do not know is an error. */
export function rejectUnknownArguments(args: string[]): void {
  const known = [...HARNESSES.map((harness) => `--${harness}`), "--all", "--dry-run", "--mode"];
  const unknown = args.find((arg, at) => {
    const isModeName = arg.startsWith("--mode=") || (args[at - 1] === "--mode" && !arg.startsWith("-"));
    return !known.includes(arg) && !isModeName;
  });
  if (unknown !== undefined) {
    throw new UsageError(`Unknown option '${unknown}'. See 'safe-chain-guard --help'.`);
  }
}

/** What is left without the flags: the command of `check`. */
export function positionalArguments(args: string[]): string[] {
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (FLAGS_WITH_VALUE.includes(arg)) i++;
    else if (!arg.startsWith("--")) positional.push(arg);
  }
  return positional;
}
