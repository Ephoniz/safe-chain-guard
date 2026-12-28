import assert from "node:assert/strict";
import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import path from "node:path";
import type { Machine } from "../../src/doctor.ts";
import { installHooks } from "../../src/installer.ts";
import { toPosixPath } from "../../src/policy.ts";
import type { DoctorCheckResult, DoctorReport, HarnessKind } from "../../src/types.ts";
import { AGENTS } from "./agents.ts";

/**
 * Simulated computers for `doctor`: a temporary home folder, and prepared answers for the programs that
 * it starts. Windows and Unix are both tested on any system, whatever is installed there.
 */

export type Platform = "win32" | "linux";
export type Answer = ReturnType<Machine["startProgram"]>;
export const PLATFORMS: Platform[] = ["linux", "win32"];
export const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
export const WINDOWS_POWERSHELL = /^[A-Z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i;

// The names of the checks in the report, and the beginning of some results
export const BINARY = "safe-chain binary";
export const SHIMS = "safe-chain shims & integrity";

export const NPM = {
  linux: "Non-interactive sh npm resolution",
  win32: "PowerShell -NoProfile npm resolution",
};

export const BINARY_ON_PATH = "Non-interactive safe-chain binary on PATH";
export const GIT_BASH_SHIMS = "Windows Git Bash POSIX shims (Claude Code)";
export const HOOKS = "Installed harness hooks (live probe)";
export const HOOKS_FAILED = "fail: Hook failed live bypass probe for:";
export const HOOKS_WORK = "pass: Verified live deny response for:";
export const NO_HOOKS = "warn: No harness hooks installed yet";
export const CLAUDE_SETTINGS = "Claude Code settings";
export const SHIMS_UP_TO_DATE = "POSIX shims up to date";
export const COVERAGE = "Claude Code shell tool coverage";

// Where Safe Chain keeps its files in a home folder
export const binDir = (home: string): string => path.join(home, ".safe-chain", "bin");
export const shimsDir = (home: string): string => path.join(home, ".safe-chain", "shims");
export const posixShimsDir = (home: string): string => path.join(home, ".safe-chain", "posix-shims");

export const npmShim = (home: string, platform: Platform): string =>
  path.join(shimsDir(home), platform === "win32" ? "npm.cmd" : "npm");

/** Installs the hooks of the guard, as `safe-chain-guard install` does. */
export function installGuard(home: string, platform: Platform, targets: HarnessKind[] = AGENTS): void {
  const program = { nodeExecPath: "/opt/node", cliPath: "/opt/safe-chain-guard/dist/cli.js" };
  installHooks({ targets, platform, homeDir: home, ...program });
}

export const printed = (stdout: string): Answer => ({ status: 0, stdout });

/** The denial that each agent understands. */
export const DENY: Record<HarnessKind, string> = {
  antigravity: JSON.stringify({ decision: "deny" }),
  claude: JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }),
  codex: JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }),
};

/** What the programs of the simulated computer answer. By default everything is protected. */
export interface Answers {
  npm?: Answer;
  safeChain?: Answer;
  npmInGitBash?: Answer;
  /** `payload` is what the hook reads: the tool call that it must judge. */
  hook?: (harness: HarnessKind, payload: string, commandLine: string) => Answer;
  gitBash?: string | null;
  envPath?: string;
}

export interface StartedProgram {
  file: string;
  args: string[];
  options: SpawnSyncOptionsWithStringEncoding;
}

export function computer(home: string, answers: Answers = {}): Machine & { started: StartedProgram[] } {
  const {
    npm,
    safeChain = printed("/home/pam/.safe-chain/bin/safe-chain"),
    npmInGitBash = printed(`${toPosixPath(posixShimsDir(home))}/npm`),
    hook = (harness) => printed(DENY[harness]),
    gitBash = GIT_BASH,
    envPath = binDir(home),
  } = answers;
  const started: StartedProgram[] = [];
  const startProgram: Machine["startProgram"] = (file, args, options) => {
    started.push({ file, args, options });
    const script = args.at(-1) ?? file;
    if (options.input !== undefined) {
      const harness = AGENTS.find((agent) => script.includes(`--harness ${agent}`));
      assert.ok(harness, `not a hook of the guard: ${script}`);
      return hook(harness, String(options.input), script);
    }
    if (file === gitBash) return npmInGitBash;
    if (script.includes("safe-chain")) return safeChain;
    return npm ?? printed(npmShim(home, WINDOWS_POWERSHELL.test(file) ? "win32" : "linux"));
  };
  return { started, startProgram, envPath, fileExists: (file) => file === gitBash };
}

export function findCheck(report: DoctorReport, name: string): DoctorCheckResult | undefined {
  return report.checks.find((check) => check.name === name);
}

/** The outcome of one check, as `status: summary`. */
export function outcome(report: DoctorReport, name: string): string {
  const check = findCheck(report, name);
  return check ? `${check.status}: ${check.summary}` : "not reported";
}

export const fixFor = (report: DoctorReport, name: string): string =>
  findCheck(report, name)?.remediation ?? "none";

export const detailOf = (report: DoctorReport, name: string): string =>
  findCheck(report, name)?.detail ?? "none";

export interface HookGroup {
  matcher?: unknown;
  hooks: unknown[];
}

export interface ClaudeSettings {
  hooks: { PreToolUse: HookGroup[] };
}
