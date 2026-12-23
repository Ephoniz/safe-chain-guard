#!/usr/bin/env node
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatDoctorReport, runDoctor } from "./doctor.ts";
import { formatHookOutput, inferShellFlavor, parseHookInput } from "./harnesses.ts";
import { installHooks, uninstallHooks } from "./installer.ts";
import { evaluateCommand } from "./policy.ts";
import type { EnforcementMode, HarnessKind, ShellFlavor } from "./types.ts";

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", () => resolve(""));
  });
}

function getFlagValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  if (idx >= 0 && args[idx + 1] && !args[idx + 1]!.startsWith("-")) {
    return args[idx + 1];
  }
  const prefix = `${flag}=`;
  const inline = args.find((a) => a.startsWith(prefix));
  return inline ? inline.slice(prefix.length) : undefined;
}

function parseMode(args: string[]): EnforcementMode {
  const raw = (getFlagValue(args, "--mode") ?? process.env.SAFE_CHAIN_GUARD_MODE ?? "hybrid").toLowerCase();
  return raw === "strict" ? "strict" : "hybrid";
}

function parseHarness(args: string[]): HarnessKind | undefined {
  const raw = getFlagValue(args, "--harness")?.toLowerCase();
  if (raw === "antigravity" || raw === "claude" || raw === "codex") {
    return raw;
  }
  return undefined;
}

function parseShell(args: string[]): ShellFlavor | undefined {
  const raw = (getFlagValue(args, "--shell") ?? process.env.SAFE_CHAIN_GUARD_SHELL)?.toLowerCase();
  if (raw === "powershell" || raw === "pwsh") return "powershell";
  if (raw === "bash" || raw === "sh" || raw === "posix") return "bash";
  return undefined;
}

function collectTargets(args: string[]): HarnessKind[] {
  if (args.includes("--all")) {
    return ["antigravity", "claude", "codex"];
  }
  const targets: HarnessKind[] = [];
  if (args.includes("--antigravity")) targets.push("antigravity");
  if (args.includes("--claude")) targets.push("claude");
  if (args.includes("--codex")) targets.push("codex");
  return targets;
}

function printHelp(): void {
  console.log(`safe-chain-guard — Deterministic PreToolUse guardrail for Aikido Safe Chain

Usage:
  safe-chain-guard hook [--harness antigravity|claude|codex] [--mode hybrid|strict] [--shell powershell|bash]
      Reads a PreToolUse hook JSON payload from stdin and writes the decision JSON to stdout.

  safe-chain-guard check "<command>" [--harness antigravity|claude|codex] [--mode hybrid|strict] [--shell powershell|bash]
      Dry-run policy evaluation on a shell command and print the decision.

  safe-chain-guard doctor [--json]
      Check Safe Chain binary, shims, non-interactive PATH resolution, and installed harness hooks.

  safe-chain-guard install (--antigravity | --claude | --codex | --all) [--mode hybrid|strict] [--dry-run]
      Idempotently install PreToolUse hooks into selected agent harness configs.

  safe-chain-guard uninstall (--antigravity | --claude | --codex | --all) [--dry-run]
      Remove safe-chain-guard entries from selected agent harness configs.
`);
}

async function runHookCommand(args: string[]): Promise<void> {
  const forcedHarness = parseHarness(args);
  const mode = parseMode(args);
  const forcedShell = parseShell(args);

  const rawStdin = (await readStdin()).trim();
  if (!rawStdin) {
    process.stdout.write("{}\n");
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawStdin);
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  const parsed = parseHookInput(payload, forcedHarness);
  if (!parsed.command) {
    process.stdout.write("{}\n");
    return;
  }

  const shell = forcedShell ?? inferShellFlavor(parsed.harness, process.platform);
  const decision = evaluateCommand(parsed.command, { mode, shell });
  const output = formatHookOutput(parsed, decision);
  process.stdout.write(`${JSON.stringify(output)}\n`);
}

function runCheckCommand(args: string[]): void {
  const mode = parseMode(args);
  const harness = parseHarness(args) ?? "antigravity";
  const shell = parseShell(args) ?? inferShellFlavor(harness, process.platform);

  // Extract first positional argument after `check` that isn't a flag value
  const positional: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (token === "--mode" || token === "--harness" || token === "--shell") {
      i++;
      continue;
    }
    if (token.startsWith("--")) {
      continue;
    }
    positional.push(token);
  }

  const command = positional.join(" ");
  if (!command) {
    console.error("Error: provide a command string to check. Example: safe-chain-guard check \"npm install express\"");
    process.exitCode = 1;
    return;
  }

  const decision = evaluateCommand(command, { mode, shell });
  console.log(JSON.stringify({
    command,
    mode,
    shell,
    action: decision.action,
    reason: decision.reason ?? null,
    rewrittenCommand: decision.rewrittenCommand ?? null,
    invocations: decision.analysis.invocations,
    tamperingReasons: decision.analysis.tamperingReasons,
  }, null, 2));

  if (decision.action === "deny") {
    process.exitCode = 2;
  }
}

async function main(): Promise<void> {
  const [, , subcommand, ...rest] = process.argv;

  if (!subcommand || subcommand === "-h" || subcommand === "--help" || subcommand === "help") {
    printHelp();
    return;
  }

  if (subcommand === "hook") {
    await runHookCommand(rest);
    return;
  }

  if (subcommand === "check") {
    runCheckCommand(rest);
    return;
  }

  if (subcommand === "doctor") {
    const report = runDoctor();
    if (rest.includes("--json")) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatDoctorReport(report));
    }
    if (!report.healthy) {
      process.exitCode = 1;
    }
    return;
  }

  if (subcommand === "install") {
    const targets = collectTargets(rest);
    if (targets.length === 0) {
      console.error("Specify at least one target: --antigravity, --claude, --codex, or --all");
      process.exitCode = 1;
      return;
    }
    const cliPath = path.resolve(fileURLToPath(import.meta.url));
    const results = installHooks({
      targets,
      cliPath,
      mode: parseMode(rest),
      dryRun: rest.includes("--dry-run"),
    });
    for (const r of results) {
      console.log(r.message);
    }
    return;
  }

  if (subcommand === "uninstall") {
    const targets = collectTargets(rest);
    if (targets.length === 0) {
      console.error("Specify at least one target: --antigravity, --claude, --codex, or --all");
      process.exitCode = 1;
      return;
    }
    const results = uninstallHooks(targets, undefined, rest.includes("--dry-run"));
    for (const r of results) {
      console.log(r.message);
    }
    return;
  }

  console.error(`Unknown subcommand: '${subcommand}'`);
  printHelp();
  process.exitCode = 1;
}

await main();
