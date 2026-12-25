import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLAUDE_SHELL_TOOLS, getConfigPath, isGuardHookCommand } from "./installer.ts";
import { detectSafeChainInstall, toPosixPath } from "./policy.ts";
import type { DoctorCheckResult, DoctorReport, HarnessKind } from "./types.ts";

/** Windows looks for programs in the current folder first, and `doctor` may run inside any repository. */
function system32(...parts: string[]): string {
  return path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);
}

const WINDOWS_POWERSHELL = system32("WindowsPowerShell", "v1.0", "powershell.exe");
const CMD = system32("cmd.exe");

function trustedSpawn(): { cwd: string; env: NodeJS.ProcessEnv; windowsHide: true } {
  return {
    cwd: os.homedir(),
    env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" },
    windowsHide: true,
  };
}

/** What `where safe-chain` would find, without starting a program. */
export function findOnWindowsPath(names: string[], envPath: string): string | null {
  for (const dir of envPath.split(";").map((d) => d.trim().replace(/^"|"$/g, ""))) {
    if (!path.win32.isAbsolute(dir)) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

function runProbe(
  cmd: string,
  args: string[],
  input?: string,
): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, {
    ...trustedSpawn(),
    input,
    encoding: "utf8",
    timeout: 5000,
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
  };
}

function isSafeChainShimPath(resolvedPath: string): boolean {
  const norm = resolvedPath.toLowerCase().replace(/\\/g, "/");
  return norm.includes("/.safe-chain/shims/") || norm.includes("/.safe-chain/posix-shims/");
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/)[0] ?? "").trim();
}

function verifyShimIntegrity(shimsDir: string, platform: NodeJS.Platform): { ok: boolean; detail: string } {
  const npmShim = path.join(shimsDir, platform === "win32" ? "npm.cmd" : "npm");
  if (!fs.existsSync(npmShim)) {
    return { ok: false, detail: `Expected shim ${npmShim} does not exist.` };
  }
  try {
    const content = fs.readFileSync(npmShim, "utf8");
    if (content.toLowerCase().includes("safe-chain")) {
      return { ok: true, detail: `Verified ${path.basename(npmShim)} invokes safe-chain.` };
    }
    return { ok: false, detail: `${npmShim} does not reference 'safe-chain' — shim may have been tampered with!` };
  } catch (err) {
    return { ok: false, detail: `Could not read ${npmShim}: ${err instanceof Error ? err.message : String(err)}` };
  }
}

function extractInstalledHookCommand(harness: HarnessKind, homeDir: string): string | null {
  const configPath = getConfigPath(harness, homeDir);
  if (!fs.existsSync(configPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(configPath, "utf8")) as Record<string, unknown>;
    if (harness === "antigravity") {
      const entry = parsed["safe-chain-guard"] as Record<string, unknown> | undefined;
      if (!entry || entry.enabled === false || !Array.isArray(entry.PreToolUse)) return null;
      const firstGroup = entry.PreToolUse[0] as Record<string, unknown> | undefined;
      const firstHook = Array.isArray(firstGroup?.hooks) ? (firstGroup.hooks[0] as Record<string, unknown>) : undefined;
      return typeof firstHook?.command === "string" ? firstHook.command : null;
    }
    const hooksObj = parsed.hooks as Record<string, unknown> | undefined;
    const pre = Array.isArray(hooksObj?.PreToolUse) ? hooksObj.PreToolUse : [];
    for (const group of pre) {
      const g = group as Record<string, unknown>;
      if (!Array.isArray(g.hooks)) continue;
      for (const h of g.hooks) {
        const cmd = (h as Record<string, unknown>).command;
        if (isGuardHookCommand(cmd)) {
          return cmd;
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

/** Shell tools of Claude Code that the installed matchers miss (e.g. PowerShell on v0.1.0 installs). */
export function findUncoveredClaudeTools(homeDir: string): string[] {
  let pre: unknown[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(getConfigPath("claude", homeDir), "utf8")) as {
      hooks?: { PreToolUse?: unknown[] };
    };
    pre = Array.isArray(parsed.hooks?.PreToolUse) ? parsed.hooks.PreToolUse : [];
  } catch {
    return [];
  }
  const covered = new Set<string>();
  for (const group of pre as Array<{ matcher?: unknown; hooks?: Array<{ command?: unknown }> }>) {
    if (!Array.isArray(group?.hooks) || !group.hooks.some((h) => isGuardHookCommand(h?.command))) continue;
    for (const name of String(group.matcher ?? "").split("|")) covered.add(name.trim());
  }
  return covered.size === 0 ? [] : CLAUDE_SHELL_TOOLS.filter((tool) => !covered.has(tool));
}

/** Launch a hook command the way the harness does, so quoting mistakes show up here. */
export function launchHook(
  harness: HarnessKind,
  commandLine: string,
  input: string,
  platform: NodeJS.Platform = process.platform,
): { status: number | null; stdout: string } {
  const options = { ...trustedSpawn(), input, encoding: "utf8", timeout: 10000 } as const;
  const res =
    harness === "codex" && platform === "win32"
      ? spawnSync(WINDOWS_POWERSHELL, ["-NoProfile", "-Command", commandLine], options)
      : spawnSync(commandLine, { ...options, shell: platform === "win32" ? CMD : "/bin/sh" });
  return { status: res.status, stdout: (res.stdout ?? "").trim() };
}

function probeInstalledHook(harness: HarnessKind, commandLine: string, platform: NodeJS.Platform): boolean {
  const testPayload =
    harness === "antigravity"
      ? JSON.stringify({
          hookEventName: "PreToolUse",
          toolCall: {
            name: "run_command",
            args: { CommandLine: "/usr/bin/npm install safe-chain-test" },
          },
        })
      : JSON.stringify({
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command: "/usr/bin/npm install safe-chain-test" },
        });

  const { status, stdout } = launchHook(harness, commandLine, testPayload, platform);
  if (status !== 0 || !stdout) return false;
  try {
    const out = JSON.parse(stdout) as Record<string, unknown>;
    if (harness === "antigravity") {
      return out.decision === "deny";
    }
    const specific = out.hookSpecificOutput as Record<string, unknown> | undefined;
    return specific?.permissionDecision === "deny";
  } catch {
    return false;
  }
}

/** Codex sends patches in `command`: check that the hook reads them as file edits. */
function probeCodexPatch(commandLine: string, platform: NodeJS.Platform): boolean {
  const payload = JSON.stringify({
    hook_event_name: "PreToolUse",
    tool_name: "apply_patch",
    tool_input: { command: "*** Begin Patch\n*** Add File: .npmrc\n+x\n*** End Patch" },
  });
  const { status, stdout } = launchHook("codex", commandLine, payload, platform);
  return status === 0 && stdout.includes('"deny"');
}

function findGitBash(): string | null {
  const candidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

export function runDoctor(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): DoctorReport {
  const safeChain = detectSafeChainInstall(homeDir, platform);
  const checks: DoctorCheckResult[] = [];

  if (safeChain.hasBinary) {
    checks.push({
      name: "safe-chain binary",
      status: "pass",
      summary: `Found at ${safeChain.binaryPath}`,
    });
  } else {
    checks.push({
      name: "safe-chain binary",
      status: "fail",
      summary: `Not found in ${safeChain.binDir}`,
      remediation: "Install Aikido Safe Chain from https://github.com/AikidoSec/safe-chain/releases",
    });
  }

  if (safeChain.hasShims) {
    const integrity = verifyShimIntegrity(safeChain.shimsDir, platform);
    checks.push({
      name: "safe-chain shims & integrity",
      status: integrity.ok ? "pass" : "fail",
      summary: integrity.ok
        ? `Found ${safeChain.availableShims.length} shims (${integrity.detail})`
        : integrity.detail,
      detail: integrity.ok ? safeChain.availableShims.join(", ") : undefined,
      remediation: integrity.ok ? undefined : "Re-run 'safe-chain setup-ci' to restore unmodified shims.",
    });
  } else {
    checks.push({
      name: "safe-chain shims & integrity",
      status: "fail",
      summary: `No shims found in ${safeChain.shimsDir}`,
      remediation: "Run 'safe-chain setup-ci' to generate executable PATH shims.",
    });
  }

  if (platform === "win32") {
    const pwshNpm = runProbe(WINDOWS_POWERSHELL, [
      "-NoProfile",
      "-Command",
      "$c = Get-Command npm -ErrorAction SilentlyContinue; if ($c) { $c.Source }",
    ]);
    const resolvedPwshNpm = firstLine(pwshNpm.stdout);
    if (!resolvedPwshNpm) {
      checks.push({
        name: "PowerShell -NoProfile npm resolution",
        status: "warn",
        summary: "npm not found on PATH in non-interactive PowerShell",
      });
    } else if (isSafeChainShimPath(resolvedPwshNpm)) {
      checks.push({
        name: "PowerShell -NoProfile npm resolution",
        status: "pass",
        summary: `Intercepted by Safe Chain shim (${resolvedPwshNpm})`,
      });
    } else {
      checks.push({
        name: "PowerShell -NoProfile npm resolution",
        status: "warn",
        summary: `Bypasses Safe Chain -> resolves to ${resolvedPwshNpm}`,
        detail:
          "Non-interactive PowerShell skips $PROFILE (shell functions). On Windows, System PATH also takes precedence over User PATH.",
        remediation:
          "Use safe-chain-guard in hybrid mode (auto-prepends shims+bin on every install) OR place ~/.safe-chain/shims and ~/.safe-chain/bin ahead of Node.js in System PATH.",
      });
    }

    const resolvedBin = findOnWindowsPath(["safe-chain.exe", "safe-chain.cmd"], process.env.PATH ?? "");
    if (resolvedBin) {
      checks.push({
        name: "Non-interactive safe-chain binary on PATH",
        status: "pass",
        summary: `Reachable at ${resolvedBin}`,
      });
    } else {
      checks.push({
        name: "Non-interactive safe-chain binary on PATH",
        status: "warn",
        summary: "safe-chain.exe is NOT on non-interactive PATH",
        detail:
          "Important: Safe Chain's Windows shim (npm.cmd) checks 'where safe-chain' and silently falls back to raw unprotected npm if safe-chain.exe is missing from PATH!",
        remediation:
          "safe-chain-guard hybrid mode automatically prepends BOTH shims and bin to PATH.",
      });
    }

    // B2: Windows Git Bash POSIX shims check (for Claude Code on Windows)
    const gitBash = findGitBash();
    if (gitBash) {
      if (!safeChain.hasPosixShims) {
        checks.push({
          name: "Windows Git Bash POSIX shims (Claude Code)",
          status: "warn",
          summary: `No extensionless POSIX shims found in ${safeChain.posixShimsDir}`,
          detail: "Git Bash ignores Windows .cmd shims; Claude Code on Windows needs extensionless POSIX shims.",
          remediation: "Run 'safe-chain-guard install --claude' to generate extensionless POSIX shims.",
        });
      } else {
        const posixShims = toPosixPath(safeChain.posixShimsDir);
        const posixBin = toPosixPath(safeChain.binDir);
        const probe = runProbe(gitBash, [
          "-c",
          `export PATH='${posixShims}:${posixBin}':"$PATH" && command -v npm`,
        ]);
        const resolved = firstLine(probe.stdout);
        checks.push(
          probe.ok && isSafeChainShimPath(resolved)
            ? {
                name: "Windows Git Bash POSIX shims (Claude Code)",
                status: "pass",
                summary: `Git Bash resolves npm -> ${resolved}`,
              }
            : {
                name: "Windows Git Bash POSIX shims (Claude Code)",
                status: "fail",
                summary: `Git Bash did not resolve npm to posix-shims (got '${resolved || "none"}')`,
                remediation: "Re-run 'safe-chain-guard install --claude' to regenerate POSIX shims.",
              },
        );
      }
    }
  } else {
    const shNpm = runProbe("/bin/sh", ["-c", "command -v npm 2>/dev/null || true"]);
    const resolvedShNpm = firstLine(shNpm.stdout);
    if (!resolvedShNpm) {
      checks.push({
        name: "Non-interactive sh npm resolution",
        status: "warn",
        summary: "npm not found in non-interactive sh",
      });
    } else if (isSafeChainShimPath(resolvedShNpm)) {
      checks.push({
        name: "Non-interactive sh npm resolution",
        status: "pass",
        summary: `Intercepted by Safe Chain shim (${resolvedShNpm})`,
      });
    } else {
      checks.push({
        name: "Non-interactive sh npm resolution",
        status: "warn",
        summary: `Bypasses Safe Chain -> resolves to ${resolvedShNpm}`,
        detail: "Non-interactive sh/bash skips ~/.bashrc and ~/.zshrc shell wrappers.",
        remediation:
          "Use safe-chain-guard in hybrid mode OR prepend ~/.safe-chain/shims and ~/.safe-chain/bin to PATH.",
      });
    }

    const shBin = runProbe("/bin/sh", ["-c", "command -v safe-chain 2>/dev/null || true"]);
    const resolvedBin = firstLine(shBin.stdout);
    checks.push(
      resolvedBin
        ? {
            name: "Non-interactive safe-chain binary on PATH",
            status: "pass",
            summary: `Reachable at ${resolvedBin}`,
          }
        : {
            name: "Non-interactive safe-chain binary on PATH",
            status: "warn",
            summary: "safe-chain binary not on non-interactive PATH",
            remediation:
              "safe-chain-guard hybrid mode prepends both shims and bin automatically.",
          },
    );
  }

  const harnesses: HarnessKind[] = ["antigravity", "claude", "codex"];
  const working: string[] = [];
  const broken: string[] = [];

  for (const h of harnesses) {
    const cmd = extractInstalledHookCommand(h, homeDir);
    if (!cmd) continue;
    const label = h === "antigravity" ? "Antigravity" : h === "claude" ? "Claude Code" : "Codex CLI";
    if (probeInstalledHook(h, cmd, platform) && (h !== "codex" || probeCodexPatch(cmd, platform))) {
      working.push(label);
    } else {
      broken.push(label);
    }
  }

  if (broken.length > 0) {
    checks.push({
      name: "Installed harness hooks (live probe)",
      status: "fail",
      summary: `Hook failed live bypass probe for: ${broken.join(", ")}`,
      detail: working.length > 0 ? `Working: ${working.join(", ")}` : undefined,
      remediation: "Re-run 'safe-chain-guard install --all' so hook commands point to a valid Node & dist/cli.js path.",
    });
  } else if (working.length > 0) {
    checks.push({
      name: "Installed harness hooks (live probe)",
      status: "pass",
      summary: `Verified live deny response for: ${working.join(", ")}`,
      detail: working.includes("Codex CLI")
        ? "Codex also needs your approval, which doctor cannot check: approve both hooks with '/hooks' after every install."
        : undefined,
    });
  } else {
    checks.push({
      name: "Installed harness hooks (live probe)",
      status: "warn",
      summary: "No harness hooks installed yet",
      remediation: "Run 'safe-chain-guard install --antigravity --claude --codex' (or --dry-run first).",
    });
  }

  if (platform === "win32" && safeChain.hasPosixShims) {
    const missing = safeChain.availableShims.filter((name) => !safeChain.posixShims?.includes(name));
    if (missing.length > 0) {
      checks.push({
        name: "POSIX shims up to date",
        status: "fail",
        summary: `Missing in ${safeChain.posixShimsDir}: ${missing.join(", ")}`,
        remediation: "Run 'safe-chain-guard install --claude' to regenerate them.",
      });
    }
  }

  const uncovered = findUncoveredClaudeTools(homeDir);
  if (uncovered.length > 0) {
    checks.push({
      name: "Claude Code shell tool coverage",
      status: "fail",
      summary: `Hook does not run for: ${uncovered.join(", ")}`,
      detail: "Package installs through these tools skip safe-chain-guard entirely.",
      remediation: "Re-run 'safe-chain-guard install --claude' to update the hook matcher.",
    });
  }

  const healthy = !checks.some((c) => c.status === "fail");
  return { platform, safeChain, checks, healthy };
}

export interface FormatDoctorOptions {
  color?: boolean;
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
} as const;

function shouldUseColor(explicit?: boolean): boolean {
  if (typeof explicit === "boolean") return explicit;
  if ("NO_COLOR" in process.env) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(process.stdout.isTTY);
}

export function formatDoctorReport(
  report: DoctorReport,
  options: FormatDoctorOptions = {},
): string {
  const useColor = shouldUseColor(options.color);
  const paint = (code: string, text: string): string =>
    useColor ? `${code}${text}${ANSI.reset}` : text;

  const lines: string[] = [];
  lines.push(paint(`${ANSI.bold}${ANSI.cyan}`, `safe-chain-guard doctor (${report.platform})`));
  lines.push(paint(ANSI.dim, "=".repeat(48)));

  for (const check of report.checks) {
    const badge =
      check.status === "pass"
        ? paint(`${ANSI.bold}${ANSI.green}`, "[PASS]")
        : check.status === "warn"
          ? paint(`${ANSI.bold}${ANSI.yellow}`, "[WARN]")
          : paint(`${ANSI.bold}${ANSI.red}`, "[FAIL]");
    lines.push(`${badge} ${paint(ANSI.bold, check.name)}: ${check.summary}`);
    if (check.detail) {
      lines.push(`       ${paint(ANSI.dim, `Detail: ${check.detail}`)}`);
    }
    if (check.remediation) {
      lines.push(`       ${paint(ANSI.cyan, "Fix:")}    ${check.remediation}`);
    }
  }

  lines.push("");
  lines.push(
    report.healthy
      ? paint(ANSI.green, "Overall: Safe Chain binary + shims are ready for safe-chain-guard hybrid enforcement.")
      : paint(ANSI.red, "Overall: Action required — resolve FAIL checks above (guard fails closed on missing/broken setup)."),
  );
  return lines.join("\n");
}
