import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectSafeChainInstall } from "./policy.ts";
import type { DoctorCheckResult, DoctorReport } from "./types.ts";

function runProbe(
  cmd: string,
  args: string[],
): { ok: boolean; stdout: string; stderr: string } {
  const res = spawnSync(cmd, args, {
    encoding: "utf8",
    timeout: 5000,
    windowsHide: true,
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout ?? "").trim(),
    stderr: (res.stderr ?? "").trim(),
  };
}

function isSafeChainShimPath(resolvedPath: string): boolean {
  const norm = resolvedPath.toLowerCase().replace(/\\/g, "/");
  return norm.includes("/.safe-chain/shims/");
}

function firstLine(text: string): string {
  return (text.split(/\r?\n/)[0] ?? "").trim();
}

function checkHarnessInstalled(configPath: string, marker: string): boolean {
  if (!fs.existsSync(configPath)) return false;
  try {
    return fs.readFileSync(configPath, "utf8").includes(marker);
  } catch {
    return false;
  }
}

export function runDoctor(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): DoctorReport {
  const safeChain = detectSafeChainInstall(homeDir, platform);
  const checks: DoctorCheckResult[] = [];

  // 1. Safe Chain binary check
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

  // 2. Safe Chain shims directory check
  if (safeChain.hasShims) {
    checks.push({
      name: "safe-chain shims",
      status: "pass",
      summary: `Found ${safeChain.availableShims.length} shims in ${safeChain.shimsDir}`,
      detail: safeChain.availableShims.join(", "),
    });
  } else {
    checks.push({
      name: "safe-chain shims",
      status: "fail",
      summary: `No shims found in ${safeChain.shimsDir}`,
      remediation: "Run 'safe-chain setup-ci' to generate executable PATH shims.",
    });
  }

  // 3. Non-interactive shell PATH probes (the exact vibe-coding gap!)
  if (platform === "win32") {
    const pwshNpm = runProbe("powershell", [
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

    const cmdSafeChain = runProbe("cmd", ["/c", "where", "safe-chain"]);
    const resolvedBin = firstLine(cmdSafeChain.stdout);
    if (cmdSafeChain.ok && resolvedBin) {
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
          "safe-chain-guard hybrid mode automatically prepends BOTH shims and bin to PATH. If relying on global PATH alone, add ~/.safe-chain/bin too.",
      });
    }
  } else {
    const shNpm = runProbe("sh", ["-c", "command -v npm 2>/dev/null || true"]);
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

    const shBin = runProbe("sh", ["-c", "command -v safe-chain 2>/dev/null || true"]);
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

  // 4. Harness hook installation status
  const agyHooksPath = path.join(homeDir, ".gemini", "config", "hooks.json");
  const claudeSettingsPath = path.join(homeDir, ".claude", "settings.json");
  const codexHooksPath = path.join(homeDir, ".codex", "hooks.json");

  const installedHarnesses: string[] = [];
  if (checkHarnessInstalled(agyHooksPath, "safe-chain-guard")) installedHarnesses.push("Antigravity");
  if (checkHarnessInstalled(claudeSettingsPath, "safe-chain-guard")) installedHarnesses.push("Claude Code");
  if (checkHarnessInstalled(codexHooksPath, "safe-chain-guard")) installedHarnesses.push("Codex CLI");

  checks.push({
    name: "Harness hooks installed",
    status: installedHarnesses.length > 0 ? "pass" : "warn",
    summary:
      installedHarnesses.length > 0
        ? `Active for: ${installedHarnesses.join(", ")}`
        : "No harness hooks installed yet",
    remediation:
      installedHarnesses.length > 0
        ? undefined
        : "Run 'safe-chain-guard install --antigravity --claude --codex' (or --dry-run first).",
  });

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
      : paint(ANSI.red, "Overall: Action required — Safe Chain binary or shims are missing (guard will fail closed on installs)."),
  );
  return lines.join("\n");
}
