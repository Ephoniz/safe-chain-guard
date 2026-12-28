#!/usr/bin/env node
/** The command line. Each subcommand has a file in `cli/`, and `cli/arguments.ts` reads the flags. */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UsageError } from "./cli/arguments.ts";
import { runCheckCommand } from "./cli/check.ts";
import { HELP } from "./cli/help.ts";
import { runHookCommand } from "./cli/hook.ts";
import { runInstallCommand, runUninstallCommand } from "./cli/install.ts";
import { formatDoctorReport, runDoctor } from "./doctor.ts";

/** The hooks start this file. It is in `dist/` once built, and in `src/` during development. */
const CLI_PATH = path.resolve(fileURLToPath(import.meta.url));
const GUARD_ROOT = path.resolve(path.dirname(CLI_PATH), "..");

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
