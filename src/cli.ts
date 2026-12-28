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
import { installHooks, uninstallHooks, modeFromAnswer } from "./installer.ts";
import {
  detectSafeChainInstall,
  evaluateCommand,
  evaluateFileWrite,
} from "./policy.ts";
import { createInterface } from "node:readline/promises";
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
  return raw === "strict" || raw === "safe" ? raw : "hybrid";
}

/** `undefined` keeps the mode of the current install, or hybrid on a first one. */
async function askMode(): Promise<EnforcementMode | undefined> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log(
      "When should safe-chain-guard ask you before an install?\n" +
        "  1) Follow the agent: no extra questions when it runs without prompts (default)\n" +
        "  2) Safe: also always ask before npx, uv run, git packages and anything else Safe Chain cannot check in full",
    );
    for (;;) {
      const mode = modeFromAnswer(await rl.question("Choose 1 or 2 (Enter keeps your current mode): "));
      if (mode !== "unknown") return mode;
    }
  } finally {
    rl.close();
  }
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
  safe-chain-guard hook [--harness antigravity|claude|codex] [--mode hybrid|safe|strict] [--shell powershell|bash]
      Reads a PreToolUse hook JSON payload from stdin and writes the decision JSON to stdout.

  safe-chain-guard check "<command>" [--harness antigravity|claude|codex] [--mode hybrid|safe|strict] [--shell powershell|bash]
      Dry-run policy evaluation on a shell command and print the decision.

  safe-chain-guard doctor [--json]
      Check Safe Chain binary, shims, POSIX Git Bash shims, non-interactive PATH, and live hooks.

  safe-chain-guard install (--antigravity | --claude | --codex | --all) [--mode hybrid|safe|strict] [--dry-run]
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
      return;
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawStdin);
    } catch {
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

    const policyContext = {
      guardRootDir,
      nodeExecPath: process.execPath,
      homeDir: os.homedir(),
      cwd: parsed.cwd,
    };
    const print = (out: Record<string, unknown> | null): void => {
      if (out !== null) process.stdout.write(`${JSON.stringify(out)}\n`);
    };

    // File-write / edit self-protection (H1 + C3)
    if (parsed.filePaths.length > 0) {
      const fileDecision = evaluateFileWrite(parsed.filePaths, policyContext);
      if (fileDecision.action === "deny" || parsed.commands.length === 0) {
        print(formatHookOutput(parsed, fileDecision));
        return;
      }
    }
    if (parsed.toolName === "apply_patch" && parsed.filePaths.length === 0) {
      print(formatDenyOutput(parsed.harness, "[safe-chain-guard] Denied: could not read any file path from this patch."));
      return;
    }

    if (parsed.commands.length === 0) {
      return;
    }

    const shell = forcedShell ?? inferShellFlavor(parsed.harness, process.platform, parsed.toolName);
    const info = detectSafeChainInstall(os.homedir(), process.platform);

    // Batch shell tools (e.g. mcp_agy-fast_fast_run_checks with commands[]) cannot safely rewrite
    // a single CommandLine field, so deny any batch containing a command that isn't cleanly allowed!
    if (parsed.commands.length > 1 || (parsed.rawArgs && Array.isArray(parsed.rawArgs.commands))) {
      for (const cmd of parsed.commands) {
        const decision = evaluateCommand(cmd, {
          mode,
          shell,
          safeChainInfo: info,
          ...policyContext,
        });
        if (decision.action !== "allow") {
          const reason =
            decision.action === "deny"
              ? (decision.reason ?? "[safe-chain-guard] Blocked command inside batch shell tool.")
              : `[safe-chain-guard] Blocked package install inside batch shell tool ('${cmd}'): run package installs via run_command so safe-chain-guard can wrap PATH safely.`;
          print(formatDenyOutput(parsed.harness, reason));
          return;
        }
      }
      return;
    }

    const decision = evaluateCommand(parsed.commands[0]!, {
      mode,
      shell,
      safeChainInfo: info,
      ...policyContext,
    });
    print(formatHookOutput(parsed, decision, mode));
  } catch (err) {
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
  const decision = evaluateCommand(command, {
    mode,
    shell,
    safeChainInfo: info,
    guardRootDir: getGuardRootDir(),
    nodeExecPath: process.execPath,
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
        isPureWithSafeOutputPipe: decision.analysis?.isPureWithSafeOutputPipe ?? false,
        isSimpleInstall: decision.analysis?.isSimpleInstall ?? false,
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
    const dryRun = rest.includes("--dry-run");
    let mode: EnforcementMode | undefined;
    if (rest.some((a) => /^--mode(?:=|$)/.test(a))) {
      mode = parseMode(rest);
      // A typo must not install a weaker mode than the one asked for
      if (getFlagValue(rest, "--mode")?.toLowerCase() !== mode) {
        console.error("Unknown --mode. Use hybrid, safe or strict.");
        process.exitCode = 1;
        return;
      }
    } else if (!dryRun && process.stdin.isTTY && process.stdout.isTTY) {
      try {
        mode = await askMode();
      } catch {
        console.error("\nCancelled, nothing was installed.");
        process.exitCode = 1;
        return;
      }
    }
    const results = installHooks({ targets, cliPath, mode, dryRun });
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
