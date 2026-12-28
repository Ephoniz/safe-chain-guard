#!/usr/bin/env node
/** The command line. Each subcommand has a file in `cli/`, and `cli/arguments.ts` reads the flags. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UsageError } from "./cli/arguments.ts";
import { runCheckCommand } from "./cli/check.ts";
import { runHookCommand } from "./cli/hook.ts";
import { runInstallCommand, runUninstallCommand } from "./cli/install.ts";
import { formatDoctorReport, runDoctor } from "./doctor.ts";

/** The hooks start this file. It is in `dist/` once built, and in `src/` during development. */
const CLI_PATH = path.resolve(fileURLToPath(import.meta.url));
const GUARD_ROOT = path.resolve(path.dirname(CLI_PATH), "..");

const POLICY_FLAGS =
  "[--harness antigravity|claude|codex] [--mode hybrid|safe|strict] [--shell powershell|bash]";
const TARGET_FLAGS = "(--antigravity | --claude | --codex | --all)";

const HELP = `safe-chain-guard — Deterministic PreToolUse guardrail for Aikido Safe Chain

Usage:
  safe-chain-guard hook ${POLICY_FLAGS}
      Reads a PreToolUse hook JSON payload from stdin and writes the decision JSON to stdout.

  safe-chain-guard check "<command>" ${POLICY_FLAGS}
      Dry-run policy evaluation on a shell command and print the decision.

  safe-chain-guard doctor [--json]
      Check Safe Chain binary, shims, POSIX Git Bash shims, non-interactive PATH, and live hooks.

  safe-chain-guard install ${TARGET_FLAGS} [--mode hybrid|safe|strict] [--dry-run]
      Idempotently install PreToolUse shell + file-protection hooks into selected agent harness configs.

  safe-chain-guard uninstall ${TARGET_FLAGS} [--dry-run]
      Remove safe-chain-guard entries from selected agent harness configs.
`;

function runDoctorCommand(args: string[]): void {
  const report = runDoctor();
  console.log(args.includes("--json") ? JSON.stringify(report, null, 2) : formatDoctorReport(report));
  if (!report.healthy) process.exitCode = 1;
}

async function run(subcommand: string | undefined, args: string[]): Promise<void> {
  switch (subcommand) {
    case "hook":
      return runHookCommand(args, GUARD_ROOT);
    case "check":
      return runCheckCommand(args, GUARD_ROOT);
    case "doctor":
      return runDoctorCommand(args);
    case "install":
      return runInstallCommand(args, CLI_PATH);
    case "uninstall":
      return runUninstallCommand(args);
    case undefined:
    case "":
    case "-h":
    case "--help":
    case "help":
      return console.log(HELP);
    default:
      console.error(`Unknown subcommand: '${subcommand}'`);
      console.log(HELP);
      process.exitCode = 1;
  }
}

const [, , subcommand, ...args] = process.argv;
try {
  await run(subcommand, args);
} catch (err) {
  if (!(err instanceof UsageError)) throw err;
  console.error(err.message);
  process.exitCode = 1;
}
