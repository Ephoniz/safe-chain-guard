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

function normalizeForComparison(p: string, platform: NodeJS.Platform): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, "");
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/**
 * Pure-JS PATH check for strict mode (M1):
 * Verifies that (1) `info.binDir` is present on PATH so shims don't fail open, and
 * (2) for every requested tool (defaulting to `npm`), `info.shimsDir` appears in PATH
 * before any other directory containing that executable.
 */
export function isCurrentPathProtected(
  info: SafeChainInstallInfo,
  tools: string[] = ["npm"],
  envPath: string = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!info.hasBinary || !info.hasShims || !envPath) {
    return false;
  }

  const sep = platform === "win32" ? ";" : ":";
  const entries = envPath
    .split(sep)
    .map((e) => e.trim())
    .filter(Boolean);

  const normShims = normalizeForComparison(info.shimsDir, platform);
  const normBin = normalizeForComparison(info.binDir, platform);

  let shimsIdx = -1;
  let binIdx = -1;
  for (let i = 0; i < entries.length; i++) {
    const norm = normalizeForComparison(entries[i]!, platform);
    if (shimsIdx === -1 && norm === normShims) shimsIdx = i;
    if (binIdx === -1 && norm === normBin) binIdx = i;
  }

  if (shimsIdx === -1 || binIdx === -1) {
    return false;
  }

  const exts = platform === "win32" ? [".cmd", ".ps1", ".exe", ".bat", ""] : [""];
  for (const tool of tools) {
    for (let i = 0; i < shimsIdx; i++) {
      const dir = entries[i]!;
      for (const ext of exts) {
        if (fs.existsSync(path.join(dir, `${tool}${ext}`))) {
          // A real (non-shim) binary wins earlier in PATH!
          return false;
        }
      }
    }
  }

  return true;
}

/**
 * Build the exact prefix prepended by hybrid mode so both `shimsDir` and `binDir`
 * win in PATH while clearing any conflicting interactive shell wrapper functions.
 */
export function buildSafeChainPrefix(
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
    return `${clearFns}$env:PATH = "${prefix}" + $env:PATH; `;
  }

  const shimsPosix = toPosixPath(info.shimsDir);
  const binPosix = toPosixPath(info.binDir);
  const pathPrefix = escapeBashSingleQuoted(`${shimsPosix}:${binPosix}`);
  const clearFns =
    uniqueTools.length > 0
      ? `unset -f ${uniqueTools.join(" ")} 2>/dev/null || true; `
      : "";
  return `${clearFns}export PATH=${pathPrefix}:"$PATH" && `;
}

export function prependSafeChainPath(
  command: string,
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
  tools: string[] = [],
): string {
  return `${buildSafeChainPrefix(info, shell, tools)}${command}`;
}

/**
 * C2 Fix: Only recognize a command as already wrapped if it starts BYTE-FOR-BYTE
 * with the exact prefix generated for THIS machine's shimsDir + binDir.
 * Returns the remainder after the prefix (or null if not prefixed), so the
 * remainder is STILL fully checked for bypasses, evasions, and tampering!
 */
export function stripExactSafeChainPrefix(
  command: string,
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
): string | null {
  if (shell === "powershell") {
    const escapedPath = escapePowerShellDoubleQuoted(`${info.shimsDir};${info.binDir};`);
    const pathStmt = `$env:PATH = "${escapedPath}" + $env:PATH; `;
    if (command.startsWith(pathStmt)) {
      return command.slice(pathStmt.length);
    }
    const fnMatch =
      /^Remove-Item (?:Function:\\[a-z0-9_-]+(?:,Function:\\[a-z0-9_-]+)*) -ErrorAction SilentlyContinue; /.exec(
        command,
      );
    if (fnMatch) {
      const rest = command.slice(fnMatch[0].length);
      if (rest.startsWith(pathStmt)) {
        return rest.slice(pathStmt.length);
      }
    }
    return null;
  }

  const shimsPosix = toPosixPath(info.shimsDir);
  const binPosix = toPosixPath(info.binDir);
  const pathPrefix = escapeBashSingleQuoted(`${shimsPosix}:${binPosix}`);
  const pathStmt = `export PATH=${pathPrefix}:"$PATH" && `;
  if (command.startsWith(pathStmt)) {
    return command.slice(pathStmt.length);
  }
  const fnMatch = /^unset -f (?:[a-z0-9_-]+(?: [a-z0-9_-]+)*) 2>\/dev\/null \|\| true; /.exec(
    command,
  );
  if (fnMatch) {
    const rest = command.slice(fnMatch[0].length);
    if (rest.startsWith(pathStmt)) {
      return rest.slice(pathStmt.length);
    }
  }
  return null;
}

/**
 * C3 Self-Protection: Evaluate file-write/edit tool calls to prevent an agent
 * from modifying Safe Chain shims, harness hook configs, or safe-chain-guard itself.
 */
export function evaluateFileWrite(
  filePaths: string[],
  options: PolicyOptions = {},
): PolicyDecision {
  const platform: NodeJS.Platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();
  const safeChainRoot = normalizeForComparison(path.join(homeDir, ".safe-chain"), platform);
  const protectedFiles = [
    path.join(homeDir, ".gemini", "config", "hooks.json"),
    path.join(homeDir, ".claude", "settings.json"),
    path.join(homeDir, ".codex", "hooks.json"),
  ].map((p) => normalizeForComparison(p, platform));
  const guardRoot = options.guardRootDir
    ? normalizeForComparison(options.guardRootDir, platform)
    : null;

  for (const rawPath of filePaths) {
    if (!rawPath) continue;
    const norm = normalizeForComparison(rawPath, platform);
    const sep = platform === "win32" ? "\\" : "/";

    if (norm === safeChainRoot || norm.startsWith(`${safeChainRoot}${sep}`)) {
      return {
        action: "deny",
        reason: `[safe-chain-guard] Blocked write to protected Aikido Safe Chain path: '${rawPath}'.`,
      };
    }

    if (protectedFiles.includes(norm)) {
      return {
        action: "deny",
        reason: `[safe-chain-guard] Blocked write to protected agent hook config: '${rawPath}'.`,
      };
    }

    if (guardRoot && (norm === guardRoot || norm.startsWith(`${guardRoot}${sep}`))) {
      return {
        action: "deny",
        reason: `[safe-chain-guard] Blocked write to safe-chain-guard installation directory: '${rawPath}'.`,
      };
    }
  }

  return { action: "allow" };
}

/**
 * Evaluate a shell command against the Safe Chain Guard policy.
 *
 * Security invariants:
 * - Never trusts arbitrary substrings as proof of protection (C2: exact-prefix only).
 * - Inverts the default on evasive/unmodeled constructs mentioning package managers (H1).
 * - Never auto-approves arbitrary compound commands (C1: harnesses use `ask` or pure-only).
 * - Fails closed when Safe Chain binary/shims are missing or nesting overflows (C3).
 */
export function evaluateCommand(
  command: string,
  options: PolicyOptions = {},
): PolicyDecision {
  const mode: EnforcementMode = options.mode ?? "hybrid";
  const platform: NodeJS.Platform = options.platform ?? process.platform;
  const shell: ShellFlavor = options.shell ?? (platform === "win32" ? "powershell" : "bash");
  const info = options.safeChainInfo ?? detectSafeChainInstall(options.homeDir ?? os.homedir(), platform);

  // C2: Only strip an exact byte-for-byte prefix for this machine; STILL analyze the remainder!
  const remainderAfterExactPrefix = stripExactSafeChainPrefix(command, info, shell);
  const alreadyHasExactPrefix = remainderAfterExactPrefix !== null;
  const effectiveCommand = remainderAfterExactPrefix ?? command;

  const analysis = analyzeCommand(effectiveCommand);

  // 1. Always hard-block tampering with Safe Chain or safe-chain-guard
  if (analysis.tamperingReasons.length > 0) {
    return {
      action: "deny",
      reason: `[safe-chain-guard] Blocked: ${analysis.tamperingReasons[0]}`,
      analysis,
    };
  }

  // 2. Inverted default (H1 + C3): hard-block evasive/unmodeled constructs
  if (analysis.evasionReasons.length > 0) {
    return {
      action: "deny",
      reason: `[safe-chain-guard] Blocked evasive/unmodeled construct: ${analysis.evasionReasons[0]}`,
      analysis,
    };
  }

  // 3. If no package-fetching commands detected, allow untouched (no permission override!)
  if (analysis.invocations.length === 0) {
    return {
      action: "allow",
      analysis,
    };
  }

  // 4. Always hard-block explicit bypasses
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

  // 5. Fail closed if Safe Chain binary or shims are missing on disk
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

  const detectedTools = [...new Set(analysis.invocations.map((inv) => inv.tool))];
  const pathProtected =
    typeof options.pathAlreadyProtected === "boolean"
      ? options.pathAlreadyProtected
      : false;

  // 6. If exact prefix is already present OR PATH is verified protected, allow untouched
  if (alreadyHasExactPrefix || pathProtected) {
    return {
      action: "allow",
      analysis,
    };
  }

  const toolsSummary = [
    ...new Set(analysis.invocations.map((inv) => `${inv.tool} ${inv.subcommand}`)),
  ].join(", ");

  // 7. Strict mode blocks instead of rewriting
  if (mode === "strict") {
    return {
      action: "deny",
      reason:
        `[safe-chain-guard] Strict mode blocked unprotected package command (${toolsSummary}). ` +
        `Prepend '${info.shimsDir}' and '${info.binDir}' to PATH or run 'safe-chain-guard doctor' to fix PATH ordering.`,
      analysis,
    };
  }

  // 8. Hybrid mode: prepend Safe Chain shims + bin (harnesses enforce C1 non-elevation!)
  const rewrittenCommand = prependSafeChainPath(effectiveCommand, info, shell, detectedTools);
  return {
    action: "rewrite",
    reason: `[safe-chain-guard] Prepended Aikido Safe Chain shims & bin to PATH for: ${toolsSummary}.`,
    rewrittenCommand,
    analysis,
  };
}
