#!/usr/bin/env node
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { formatDoctorReport, runDoctor } from "./doctor.ts";
import {
  formatDenyOutput,
  formatHookOutput,
  inferShellFlavor,
  parseHookInput,
} from "./harnesses.ts";
import { installHooks, uninstallHooks } from "./installer.ts";
import {
  detectSafeChainInstall,
  evaluateCommand,
  evaluateFileWrite,
  isCurrentPathProtected,
} from "./policy.ts";
import type { EnforcementMode, HarnessKind, ShellFlavor } from "./types.ts";

const PM_MENTION_REGEX =
  /\b(npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm|rush|rushx|safe-chain)\b/i;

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

function getGuardRootDir(): string {
  const cliFile = path.resolve(fileURLToPath(import.meta.url));
  return path.resolve(path.dirname(cliFile), "..");
}

function printHelp(): void {
  console.log(`safe-chain-guard — Deterministic PreToolUse guardrail for Aikido Safe Chain

Usage:
  safe-chain-guard hook [--harness antigravity|claude|codex] [--mode hybrid|strict] [--shell powershell|bash]
      Reads a PreToolUse hook JSON payload from stdin and writes the decision JSON to stdout.

  safe-chain-guard check "<command>" [--harness antigravity|claude|codex] [--mode hybrid|strict] [--shell powershell|bash]
      Dry-run policy evaluation on a shell command and print the decision.

  safe-chain-guard doctor [--json]
      Check Safe Chain binary, shims, shim integrity, non-interactive PATH, and live installed hooks.

  safe-chain-guard install (--antigravity | --claude | --codex | --all) [--mode hybrid|strict] [--dry-run]
      Idempotently install PreToolUse shell + file-protection hooks into selected agent harness configs.

  safe-chain-guard uninstall (--antigravity | --claude | --codex | --all) [--dry-run]
      Remove safe-chain-guard entries from selected agent harness configs.
`);
}

async function runHookCommand(args: string[]): Promise<void> {
  const forcedHarness = parseHarness(args);
  const mode = parseMode(args);
  const forcedShell = parseShell(args);
  const fallbackHarness: HarnessKind = forcedHarness ?? "claude";
  const guardRootDir = getGuardRootDir();

  try {
    const rawStdin = (await readStdin()).trim();
    if (!rawStdin) {
      // Nothing to evaluate; emit empty stdout (no-op)
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawStdin);
    } catch {
      // C3 Fail-closed: if malformed input mentions a package manager or safe-chain, deny!
      if (PM_MENTION_REGEX.test(rawStdin)) {
        const deny = formatDenyOutput(
          fallbackHarness,
          "[safe-chain-guard] Denied: malformed PreToolUse JSON payload referencing a package manager.",
        );
        process.stdout.write(`${JSON.stringify(deny)}\n`);
      }
      return;
    }

    const parsed = parseHookInput(payload, forcedHarness);

    // File-write / edit self-protection (C3)
    if (parsed.command === null && parsed.filePaths.length > 0) {
      const fileDecision = evaluateFileWrite(parsed.filePaths, {
        guardRootDir,
        homeDir: os.homedir(),
      });
      const out = formatHookOutput(parsed, fileDecision);
      if (out !== null) {
        process.stdout.write(`${JSON.stringify(out)}\n`);
      }
      return;
    }

    if (!parsed.command) {
      return;
    }

    const shell = forcedShell ?? inferShellFlavor(parsed.harness, process.platform);
    const info = detectSafeChainInstall(os.homedir(), process.platform);

    // M1: In strict mode (and hybrid idempotency), inspect actual PATH ordering!
    const pathAlreadyProtected =
      mode === "strict"
        ? isCurrentPathProtected(info, ["npm", "pip", "pnpm", "yarn", "uv"], process.env.PATH ?? "", process.platform)
        : false;

    const decision = evaluateCommand(parsed.command, {
      mode,
      shell,
      safeChainInfo: info,
      pathAlreadyProtected,
      guardRootDir,
    });
    const output = formatHookOutput(parsed, decision);
    if (output !== null) {
      process.stdout.write(`${JSON.stringify(output)}\n`);
    }
  } catch (err) {
    // C3 Fail-closed: never silently allow on unexpected internal error!
    const msg = err instanceof Error ? err.message : String(err);
    const deny = formatDenyOutput(
      fallbackHarness,
      `[safe-chain-guard] Fail-closed due to internal hook error: ${msg}`,
    );
    process.stdout.write(`${JSON.stringify(deny)}\n`);
  }
}

function runCheckCommand(args: string[]): void {
  const mode = parseMode(args);
  const harness = parseHarness(args) ?? "antigravity";
  const shell = parseShell(args) ?? inferShellFlavor(harness, process.platform);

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
    console.error('Error: provide a command string to check. Example: safe-chain-guard check "npm install express"');
    process.exitCode = 1;
    return;
  }

  const info = detectSafeChainInstall(os.homedir(), process.platform);
  const pathAlreadyProtected =
    mode === "strict"
      ? isCurrentPathProtected(info, ["npm", "pip", "pnpm", "yarn", "uv"], process.env.PATH ?? "", process.platform)
      : false;

  const decision = evaluateCommand(command, {
    mode,
    shell,
    safeChainInfo: info,
    pathAlreadyProtected,
  });
  console.log(
    JSON.stringify(
      {
        command,
        mode,
        shell,
        action: decision.action,
        reason: decision.reason ?? null,
        rewrittenCommand: decision.rewrittenCommand ?? null,
        isPurePackageCommand: decision.analysis?.isPurePackageCommand ?? false,
        invocations: decision.analysis?.invocations ?? [],
        tamperingReasons: decision.analysis?.tamperingReasons ?? [],
        evasionReasons: decision.analysis?.evasionReasons ?? [],
      },
      null,
      2,
    ),
  );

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
