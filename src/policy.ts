import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { analyzeCommand } from "./parser.ts";
import type {
  EnforcementMode,
  PolicyDecision,
  PolicyOptions,
  SafeChainInstallInfo,
  ShellFlavor,
} from "./types.ts";

/** Detect local Aikido Safe Chain installation (`~/.safe-chain/bin` + `~/.safe-chain/shims`). */
export function detectSafeChainInstall(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): SafeChainInstallInfo {
  const rootDir = path.join(homeDir, ".safe-chain");
  const binDir = path.join(rootDir, "bin");
  const shimsDir = path.join(rootDir, "shims");

  const binCandidates =
    platform === "win32"
      ? ["safe-chain.exe", "safe-chain.cmd", "safe-chain"]
      : ["safe-chain"];

  let binaryPath: string | undefined;
  for (const candidate of binCandidates) {
    const full = path.join(binDir, candidate);
    if (fs.existsSync(full)) {
      binaryPath = full;
      break;
    }
  }

  let availableShims: string[] = [];
  if (fs.existsSync(shimsDir)) {
    try {
      const entries = fs.readdirSync(shimsDir);
      const set = new Set<string>();
      for (const entry of entries) {
        const clean = entry.toLowerCase().replace(/\.(cmd|ps1|exe|bat|sh)$/i, "");
        if (clean) set.add(clean);
      }
      availableShims = [...set].sort();
    } catch {
      availableShims = [];
    }
  }

  return {
    hasBinary: Boolean(binaryPath),
    hasShims: availableShims.length > 0,
    binDir,
    shimsDir,
    binaryPath,
    availableShims,
  };
}

/** Convert Windows drive path (`C:\Users\foo`) to Git Bash / MSYS2 POSIX path (`/c/Users/foo`). */
export function toPosixPath(p: string): string {
  const driveMatch = /^([A-Za-z]):[\\/](.*)$/.exec(p);
  if (driveMatch) {
    const drive = driveMatch[1]!.toLowerCase();
    const rest = driveMatch[2]!.replace(/\\/g, "/");
    return `/${drive}/${rest}`;
  }
  return p.replace(/\\/g, "/");
}

function escapePowerShellDoubleQuoted(value: string): string {
  return value.replace(/[`"$]/g, (ch) => "`" + ch);
}

function escapeBashSingleQuoted(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Wrap a command so BOTH `~/.safe-chain/shims` AND `~/.safe-chain/bin` are
 * prepended to `PATH`, while clearing any conflicting interactive shell
 * wrapper functions (`Function:\npm` on PowerShell, `unset -f npm` on Bash).
 *
 * Clearing conflicting shell functions for the detected tools is critical on
 * Windows: if `$PROFILE`'s `function npm` runs `safe-chain.exe` while `shims/`
 * is ALSO on `PATH`, `safe-chain.exe` spawns `shims\npm.cmd` -> a second
 * `safe-chain.exe`, crashing `@yao-pkg/pkg`'s bootstrap with `MODULE_NOT_FOUND`.
 * Routing cleanly through `shims/` avoids double-wrapping AND preserves
 * non-zero exit codes when Safe Chain blocks a malicious package.
 */
export function prependSafeChainPath(
  command: string,
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
  tools: string[] = [],
): string {
  const uniqueTools = [...new Set(tools.filter((t) => /^[a-z0-9_-]+$/i.test(t)))];

  if (shell === "powershell") {
    const prefix = escapePowerShellDoubleQuoted(`${info.shimsDir};${info.binDir};`);
    const clearFns =
      uniqueTools.length > 0
        ? `Remove-Item ${uniqueTools.map((t) => `Function:\\${t}`).join(",")} -ErrorAction SilentlyContinue; `
        : "";
    return `${clearFns}$env:PATH = "${prefix}" + $env:PATH; ${command}`;
  }

  const shimsPosix = toPosixPath(info.shimsDir);
  const binPosix = toPosixPath(info.binDir);
  const pathPrefix = escapeBashSingleQuoted(`${shimsPosix}:${binPosix}`);
  const clearFns =
    uniqueTools.length > 0
      ? `unset -f ${uniqueTools.join(" ")} 2>/dev/null || true; `
      : "";
  return `${clearFns}export PATH=${pathPrefix}:"$PATH" && ${command}`;
}

/**
 * Evaluate a shell command against the Safe Chain Guard policy.
 *
 * Hybrid mode (default):
 * 1. Hard-block any attempt to tamper with or disable Safe Chain.
 * 2. Hard-block explicit bypasses (direct binary paths like `/usr/bin/npm` or
 *    `C:\Program Files\nodejs\npm.cmd`, shell alias escapes like `\npm` or `command npm`).
 * 3. For normal package-fetching commands:
 *    - If Safe Chain binary or shims are missing -> fail closed (`deny`).
 *    - If already prepending Safe Chain PATH or `pathAlreadyProtected` -> `allow`.
 *    - Otherwise -> `rewrite` to prepend both `shimsDir` and `binDir` to `PATH`.
 *
 * Strict mode:
 * - Never rewrites; denies any unprotected package-fetching command unless
 *   `pathAlreadyProtected` or already explicitly prepended/wrapped.
 */
export function evaluateCommand(
  command: string,
  options: PolicyOptions = {},
): PolicyDecision {
  const mode: EnforcementMode = options.mode ?? "hybrid";
  const platform: NodeJS.Platform = options.platform ?? process.platform;
  const shell: ShellFlavor = options.shell ?? (platform === "win32" ? "powershell" : "bash");
  const info = options.safeChainInfo ?? detectSafeChainInstall(os.homedir(), platform);

  const analysis = analyzeCommand(command);

  // 1. Always hard-block tampering with Safe Chain itself
  if (analysis.tamperingReasons.length > 0) {
    return {
      action: "deny",
      reason: `[safe-chain-guard] Blocked: ${analysis.tamperingReasons[0]}`,
      analysis,
    };
  }

  // 2. If no package-fetching commands detected, allow untouched with zero friction
  if (analysis.invocations.length === 0) {
    return {
      action: "allow",
      analysis,
    };
  }

  // 3. Always hard-block explicit bypasses (rewriting PATH cannot neutralize absolute paths or `command`)
  const explicitBypass = analysis.invocations.find((inv) => inv.isExplicitBypass);
  if (explicitBypass) {
    return {
      action: "deny",
      reason:
        `[safe-chain-guard] Blocked explicit Safe Chain bypass: ${explicitBypass.bypassReason} ` +
        `Invoke '${explicitBypass.tool}' by bare command name so Aikido Safe Chain can inspect the package.`,
      analysis,
    };
  }

  // 4. Fail closed if Safe Chain binary or shims are missing on disk
  if (!info.hasBinary || !info.hasShims) {
    const missingParts: string[] = [];
    if (!info.hasBinary) missingParts.push(`binary (${info.binDir})`);
    if (!info.hasShims) missingParts.push(`shims (${info.shimsDir})`);
    return {
      action: "deny",
      reason:
        `[safe-chain-guard] Blocked package install ('${analysis.invocations[0]!.tool} ${analysis.invocations[0]!.subcommand}'): ` +
        `Aikido Safe Chain ${missingParts.join(" and ")} not found. ` +
        `Install Safe Chain and run 'safe-chain setup-ci' (then verify with 'safe-chain-guard doctor').`,
      analysis,
    };
  }

  // 5. Idempotency: if the command already prepends shims+bin, or PATH is verified safe
  if (analysis.alreadyProtected || options.pathAlreadyProtected) {
    return {
      action: "allow",
      analysis,
    };
  }

  const toolsSummary = [
    ...new Set(analysis.invocations.map((inv) => `${inv.tool} ${inv.subcommand}`)),
  ].join(", ");

  // 6. Strict mode blocks instead of rewriting
  if (mode === "strict") {
    return {
      action: "deny",
      reason:
        `[safe-chain-guard] Strict mode blocked unprotected package command (${toolsSummary}). ` +
        `Prepend '${info.shimsDir}' and '${info.binDir}' to PATH or run 'safe-chain-guard doctor' to fix PATH ordering.`,
      analysis,
    };
  }

  // 7. Hybrid mode: transparently prepend Safe Chain shims + bin to PATH
  const detectedTools = analysis.invocations.map((inv) => inv.tool);
  const rewrittenCommand = prependSafeChainPath(command, info, shell, detectedTools);
  return {
    action: "rewrite",
    reason: `[safe-chain-guard] Prepended Aikido Safe Chain shims & bin to PATH for: ${toolsSummary}.`,
    rewrittenCommand,
    analysis,
  };
}
