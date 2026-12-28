import { createInterface } from "node:readline/promises";
import type { InstallActionResult } from "../installer.ts";
import { installHooks, modeFromAnswer, SettingsError, uninstallHooks } from "../installer.ts";
import type { EnforcementMode } from "../types.ts";
import { flagValue, parseMode, parseTargets, rejectUnknownArguments, UsageError } from "./arguments.ts";

const USAGE = `Usage:
  safe-chain-guard install (--antigravity | --claude | --codex | --all) [--mode hybrid|safe|strict] [--dry-run]
  safe-chain-guard uninstall (--antigravity | --claude | --codex | --all) [--dry-run]`;

const MODE_QUESTION =
  "When should safe-chain-guard ask you before an install?\n" +
  "  1) Follow the agent: no extra questions when it runs without prompts (default)\n" +
  "  2) Safe: also always ask before npx, uv run, git packages " +
  "and anything else Safe Chain cannot check in full";

async function askMode(): Promise<EnforcementMode | undefined> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(MODE_QUESTION);
    for (;;) {
      const answer = await terminal.question("Choose 1 or 2 (Enter keeps your current mode): ");
      const mode = modeFromAnswer(answer);
      if (mode !== "unknown") return mode;
    }
  } catch {
    throw new UsageError("\nCancelled, nothing was installed.");
  } finally {
    terminal.close();
  }
}

/** `undefined` keeps the mode of the current install, or hybrid on a first one. */
async function chooseMode(args: string[], dryRun: boolean): Promise<EnforcementMode | undefined> {
  if (args.some((arg) => /^--mode(?:=|$)/.test(arg))) {
    const mode = parseMode(args);
    // A typo must not install a weaker mode than the one asked for
    if (flagValue(args, "--mode")?.toLowerCase() === mode) return mode;
    throw new UsageError("Unknown --mode. Use hybrid, safe or strict.");
  }
  const canAsk = !dryRun && process.stdin.isTTY && process.stdout.isTTY;
  return canAsk ? askMode() : undefined;
}

/** Makes the change and prints what was done. */
function report(change: () => InstallActionResult[]): void {
  try {
    for (const { message } of change()) console.log(message);
  } catch (error) {
    throw error instanceof SettingsError ? new UsageError(error.message) : error;
  }
}

const asksForHelp = (args: string[]): boolean => args.includes("--help") || args.includes("-h");

export async function runInstallCommand(args: string[], cliPath: string): Promise<void> {
  if (asksForHelp(args)) {
    console.log(USAGE);
    return;
  }
  rejectUnknownArguments(args);
  const targets = parseTargets(args);
  const dryRun = args.includes("--dry-run");
  const mode = await chooseMode(args, dryRun);
  report(() => installHooks({ targets, cliPath, mode, dryRun }));
}

export function runUninstallCommand(args: string[]): void {
  if (asksForHelp(args)) {
    console.log(USAGE);
    return;
  }
  rejectUnknownArguments(args);
  const targets = parseTargets(args);
  report(() => uninstallHooks(targets, undefined, args.includes("--dry-run")));
}
