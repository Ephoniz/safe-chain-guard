import type { EnforcementMode, HarnessKind, ShellFlavor } from "../types.ts";

/** Something the user can correct: they see the message, and the program ends with code 1. */
export class UsageError extends Error {}

const FLAGS_WITH_VALUE = ["--mode", "--harness", "--shell"];
const HARNESSES: HarnessKind[] = ["antigravity", "claude", "codex"];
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
  const mode = (flagValue(args, "--mode") ?? process.env.SAFE_CHAIN_GUARD_MODE ?? "hybrid").toLowerCase();
  return mode === "strict" || mode === "safe" ? mode : "hybrid";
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
