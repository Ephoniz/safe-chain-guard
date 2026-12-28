import { spawnSync } from "node:child_process";
import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CLAUDE_SHELL_TOOLS, getConfigPath, isGuardHookCommand } from "./installer.ts";
import { detectSafeChainInstall, toPosixPath } from "./policy.ts";
import type { DoctorCheckResult, DoctorReport, HarnessKind, SafeChainInstallInfo } from "./types.ts";

/** Has the shape of `spawnSync`, so that a test sees exactly what would be started, and how. */
export type StartProgram = (
  file: string,
  args: string[],
  options: SpawnSyncOptionsWithStringEncoding,
) => { status: number | null; stdout: string | null };

/** What doctor needs from the computer besides the home folder. Tests pass a simulated one. */
export interface Machine {
  startProgram: StartProgram;
  fileExists: (file: string) => boolean;
  /** The PATH variable. Only read on Windows: on Unix, `sh` does the search. */
  envPath: string;
}

function thisMachine(): Machine {
  return { startProgram: spawnSync, fileExists: fs.existsSync, envPath: process.env.PATH ?? "" };
}

// --- Starting programs ---

/** Windows looks for programs in the current folder first, and `doctor` may run inside any repository. */
function system32(...parts: string[]): string {
  return path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);
}

const WINDOWS_POWERSHELL = system32("WindowsPowerShell", "v1.0", "powershell.exe");
const CMD = system32("cmd.exe");
const GIT_BASH_LOCATIONS = [
  "C:\\Program Files\\Git\\bin\\bash.exe",
  "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
];

interface ProgramResult {
  status: number | null;
  stdout: string;
}

/** Every program of doctor starts here: from the home folder, never from the repository. */
function startFromHome(
  startProgram: StartProgram,
  file: string,
  args: string[],
  options: { timeout: number; input?: string; shell?: string },
): ProgramResult {
  const { status, stdout } = startProgram(file, args, {
    ...options,
    cwd: os.homedir(),
    env: { ...process.env, NoDefaultCurrentDirectoryInExePath: "1" },
    windowsHide: true,
    encoding: "utf8",
  });
  return { status, stdout: (stdout ?? "").trim() };
}

/** Launch a hook command the way the harness does, so quoting mistakes show up here. */
export function launchHook(
  harness: HarnessKind,
  commandLine: string,
  input: string,
  platform: NodeJS.Platform = process.platform,
  startProgram: StartProgram = spawnSync,
): ProgramResult {
  const options = { input, timeout: 10000 };
  if (harness === "codex" && platform === "win32") {
    return startFromHome(startProgram, WINDOWS_POWERSHELL, ["-NoProfile", "-Command", commandLine], options);
  }
  const shell = platform === "win32" ? CMD : "/bin/sh";
  return startFromHome(startProgram, commandLine, [], { ...options, shell });
}

/** Ask a program where something is: the first line of its answer, or "" when it has none. */
function lookUp(machine: Machine, file: string, args: string[]): { ok: boolean; location: string } {
  const { status, stdout } = startFromHome(machine.startProgram, file, args, { timeout: 5000 });
  return { ok: status === 0, location: (stdout.split(/\r?\n/)[0] ?? "").trim() };
}

/** What `where safe-chain` would find, without starting a program. */
export function findOnWindowsPath(names: string[], envPath: string): string | null {
  for (const dir of envPath.split(";").map((d) => d.trim().replace(/^"|"$/g, ""))) {
    // An empty or relative entry means the current folder, which the repository controls
    if (!path.win32.isAbsolute(dir)) continue;
    for (const name of names) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
  }
  return null;
}

// --- Safe Chain itself ---

function checkBinary(safeChain: SafeChainInstallInfo): DoctorCheckResult {
  const name = "safe-chain binary";
  if (safeChain.hasBinary) {
    return { name, status: "pass", summary: `Found at ${safeChain.binaryPath}` };
  }
  return {
    name,
    status: "fail",
    summary: `Not found in ${safeChain.binDir}`,
    remediation: "Install Aikido Safe Chain from https://github.com/AikidoSec/safe-chain/releases",
  };
}

/** Why this shim does not protect anything, or null when it calls Safe Chain. */
function findShimProblem(shim: string): string | null {
  if (!fs.existsSync(shim)) return `Expected shim ${shim} does not exist.`;
  try {
    if (fs.readFileSync(shim, "utf8").toLowerCase().includes("safe-chain")) return null;
    return `${shim} does not reference 'safe-chain' — shim may have been tampered with!`;
  } catch (err) {
    return `Could not read ${shim}: ${(err as Error).message}`;
  }
}

function checkShims(safeChain: SafeChainInstallInfo, platform: NodeJS.Platform): DoctorCheckResult {
  const name = "safe-chain shims & integrity";
  if (!safeChain.hasShims) {
    return {
      name,
      status: "fail",
      summary: `No shims found in ${safeChain.shimsDir}`,
      remediation: "Run 'safe-chain setup-ci' to generate executable PATH shims.",
    };
  }
  const npmShim = platform === "win32" ? "npm.cmd" : "npm";
  const problem = findShimProblem(path.join(safeChain.shimsDir, npmShim));
  if (problem) {
    return {
      name,
      status: "fail",
      summary: problem,
      remediation: "Re-run 'safe-chain setup-ci' to restore unmodified shims.",
    };
  }
  const shims = safeChain.availableShims;
  return {
    name,
    status: "pass",
    summary: `Found ${shims.length} shims (Verified ${npmShim} invokes safe-chain.)`,
    detail: shims.join(", "),
  };
}

/** Git Bash uses its own copy of the shims, which can miss tools that Safe Chain added later. */
function checkPosixShimsUpToDate(safeChain: SafeChainInstallInfo): DoctorCheckResult | null {
  if (!safeChain.hasPosixShims) return null;
  const missing = safeChain.availableShims.filter((shim) => !safeChain.posixShims?.includes(shim));
  if (missing.length === 0) return null;
  return {
    name: "POSIX shims up to date",
    status: "fail",
    summary: `Missing in ${safeChain.posixShimsDir}: ${missing.join(", ")}`,
    remediation: "Run 'safe-chain-guard install --claude' to regenerate them.",
  };
}

// --- What a shell without the user's profile would run ---

function isSafeChainShimPath(resolvedPath: string): boolean {
  const normalized = resolvedPath.toLowerCase().replace(/\\/g, "/");
  return ["/.safe-chain/shims/", "/.safe-chain/posix-shims/"].some((dir) => normalized.includes(dir));
}

interface ShellAdvice {
  name: string;
  npmNotFound: string;
  whyBypassed: string;
  fix: string;
}

const POWERSHELL_ADVICE: ShellAdvice = {
  name: "PowerShell -NoProfile npm resolution",
  npmNotFound: "npm not found on PATH in non-interactive PowerShell",
  whyBypassed:
    "Non-interactive PowerShell skips $PROFILE (shell functions). " +
    "On Windows, System PATH also takes precedence over User PATH.",
  fix:
    "Use safe-chain-guard in hybrid mode (auto-prepends shims+bin on every install) " +
    "OR place ~/.safe-chain/shims and ~/.safe-chain/bin ahead of Node.js in System PATH.",
};

const SH_ADVICE: ShellAdvice = {
  name: "Non-interactive sh npm resolution",
  npmNotFound: "npm not found in non-interactive sh",
  whyBypassed: "Non-interactive sh/bash skips ~/.bashrc and ~/.zshrc shell wrappers.",
  fix:
    "Use safe-chain-guard in hybrid mode " +
    "OR prepend ~/.safe-chain/shims and ~/.safe-chain/bin to PATH.",
};

function checkNpmResolution(npmPath: string, advice: ShellAdvice): DoctorCheckResult {
  const { name } = advice;
  if (!npmPath) return { name, status: "warn", summary: advice.npmNotFound };
  if (isSafeChainShimPath(npmPath)) {
    return { name, status: "pass", summary: `Intercepted by Safe Chain shim (${npmPath})` };
  }
  return {
    name,
    status: "warn",
    summary: `Bypasses Safe Chain -> resolves to ${npmPath}`,
    detail: advice.whyBypassed,
    remediation: advice.fix,
  };
}

function checkBinaryOnPath(
  binary: string | null,
  whenMissing: Pick<DoctorCheckResult, "summary" | "detail" | "remediation">,
): DoctorCheckResult {
  const name = "Non-interactive safe-chain binary on PATH";
  return binary
    ? { name, status: "pass", summary: `Reachable at ${binary}` }
    : { name, status: "warn", ...whenMissing };
}

/** Claude Code runs its Bash tool in Git Bash, where the `.cmd` shims do not work. */
function checkGitBash(safeChain: SafeChainInstallInfo, machine: Machine): DoctorCheckResult | null {
  const gitBash = GIT_BASH_LOCATIONS.find((file) => machine.fileExists(file));
  if (!gitBash) return null;

  const name = "Windows Git Bash POSIX shims (Claude Code)";
  if (!safeChain.hasPosixShims) {
    return {
      name,
      status: "warn",
      summary: `No extensionless POSIX shims found in ${safeChain.posixShimsDir}`,
      detail: "Git Bash ignores Windows .cmd shims; Claude Code on Windows needs extensionless POSIX shims.",
      remediation: "Run 'safe-chain-guard install --claude' to generate extensionless POSIX shims.",
    };
  }

  const safeChainDirs = `${toPosixPath(safeChain.posixShimsDir)}:${toPosixPath(safeChain.binDir)}`;
  const npm = lookUp(machine, gitBash, ["-c", `export PATH='${safeChainDirs}':"$PATH" && command -v npm`]);
  if (npm.ok && isSafeChainShimPath(npm.location)) {
    return { name, status: "pass", summary: `Git Bash resolves npm -> ${npm.location}` };
  }
  return {
    name,
    status: "fail",
    summary: `Git Bash did not resolve npm to posix-shims (got '${npm.location || "none"}')`,
    remediation: "Re-run 'safe-chain-guard install --claude' to regenerate POSIX shims.",
  };
}

function checkWindowsShells(safeChain: SafeChainInstallInfo, machine: Machine): (DoctorCheckResult | null)[] {
  const npm = lookUp(machine, WINDOWS_POWERSHELL, [
    "-NoProfile",
    "-Command",
    "$c = Get-Command npm -ErrorAction SilentlyContinue; if ($c) { $c.Source }",
  ]);
  const binary = findOnWindowsPath(["safe-chain.exe", "safe-chain.cmd"], machine.envPath);
  return [
    checkNpmResolution(npm.location, POWERSHELL_ADVICE),
    checkBinaryOnPath(binary, {
      summary: "safe-chain.exe is NOT on non-interactive PATH",
      detail:
        "Important: Safe Chain's Windows shim (npm.cmd) checks 'where safe-chain' and silently falls back " +
        "to raw unprotected npm if safe-chain.exe is missing from PATH!",
      remediation: "safe-chain-guard hybrid mode automatically prepends BOTH shims and bin to PATH.",
    }),
    checkGitBash(safeChain, machine),
  ];
}

function checkUnixShell(machine: Machine): DoctorCheckResult[] {
  const npm = lookUp(machine, "/bin/sh", ["-c", "command -v npm 2>/dev/null || true"]);
  const binary = lookUp(machine, "/bin/sh", ["-c", "command -v safe-chain 2>/dev/null || true"]);
  return [
    checkNpmResolution(npm.location, SH_ADVICE),
    checkBinaryOnPath(binary.location, {
      summary: "safe-chain binary not on non-interactive PATH",
      remediation: "safe-chain-guard hybrid mode prepends both shims and bin automatically.",
    }),
  ];
}

// --- The hooks in the settings of each agent ---

/** These files belong to the agents and their users, so nothing in them is certain. */
interface AgentSettings {
  hooks?: { PreToolUse?: unknown };
  "safe-chain-guard"?: { enabled?: unknown; PreToolUse?: unknown };
}

interface HookGroup {
  matcher?: unknown;
  hooks?: unknown;
}

interface Hook {
  command?: unknown;
}

function readSettings(harness: HarnessKind, homeDir: string): AgentSettings {
  return JSON.parse(fs.readFileSync(getConfigPath(harness, homeDir), "utf8")) as AgentSettings;
}

function asList<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

function antigravityHookCommand(settings: AgentSettings): string | null {
  const entry = settings["safe-chain-guard"];
  if (entry?.enabled === false) return null;
  const [group] = asList<HookGroup | undefined>(entry?.PreToolUse);
  const [hook] = asList<Hook | undefined>(group?.hooks);
  return typeof hook?.command === "string" ? hook.command : null;
}

function firstGuardHookCommand(settings: AgentSettings): string | null {
  for (const group of asList<HookGroup>(settings.hooks?.PreToolUse)) {
    for (const hook of asList<Hook>(group.hooks)) {
      if (isGuardHookCommand(hook.command)) return hook.command;
    }
  }
  return null;
}

/** The command that `install` wrote for this agent. Null when there is none, or the file is broken. */
function installedHookCommand(harness: HarnessKind, homeDir: string): string | null {
  try {
    const settings = readSettings(harness, homeDir);
    return harness === "antigravity" ? antigravityHookCommand(settings) : firstGuardHookCommand(settings);
  } catch {
    return null;
  }
}

/** Shell tools of Claude Code that the installed matchers miss (e.g. PowerShell on v0.1.0 installs). */
export function findUncoveredClaudeTools(homeDir: string): string[] {
  let groups: (HookGroup | null)[];
  try {
    groups = asList(readSettings("claude", homeDir).hooks?.PreToolUse);
  } catch {
    return [];
  }
  const guardGroups = groups.filter((group) =>
    asList<Hook | null>(group?.hooks).some((hook) => isGuardHookCommand(hook?.command)),
  );
  if (guardGroups.length === 0) return [];
  const covered = guardGroups.flatMap((group) => String(group?.matcher ?? "").split("|"));
  return CLAUDE_SHELL_TOOLS.filter((tool) => !covered.some((name) => name.trim() === tool));
}

function checkClaudeToolCoverage(homeDir: string): DoctorCheckResult | null {
  const uncovered = findUncoveredClaudeTools(homeDir);
  if (uncovered.length === 0) return null;
  return {
    name: "Claude Code shell tool coverage",
    status: "fail",
    summary: `Hook does not run for: ${uncovered.join(", ")}`,
    detail: "Package installs through these tools skip safe-chain-guard entirely.",
    remediation: "Re-run 'safe-chain-guard install --claude' to update the hook matcher.",
  };
}

// --- Do the installed hooks really deny? ---

type RunHook = (payload: object) => ProgramResult;

/** The decision in the answer of a hook. Undefined when it crashed, said nothing or wrote no JSON. */
function readDecision(harness: HarnessKind, { status, stdout }: ProgramResult): unknown {
  if (status !== 0) return undefined;
  try {
    const answer = JSON.parse(stdout) as {
      decision?: unknown;
      hookSpecificOutput?: { permissionDecision?: unknown };
    };
    return harness === "antigravity" ? answer.decision : answer.hookSpecificOutput?.permissionDecision;
  } catch {
    return undefined;
  }
}

/** Calling npm by its full path skips the shims, so a working hook must deny it. */
function deniesDirectNpm(harness: HarnessKind, runHook: RunHook): boolean {
  const command = "/usr/bin/npm install safe-chain-test";
  const payload =
    harness === "antigravity"
      ? {
          hookEventName: "PreToolUse",
          toolCall: { name: "run_command", args: { CommandLine: command } },
        }
      : { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  return readDecision(harness, runHook(payload)) === "deny";
}

/** Codex sends patches in `command`: check that the hook reads them as file edits. */
function deniesCodexPatch(runHook: RunHook): boolean {
  const { status, stdout } = runHook({
    hook_event_name: "PreToolUse",
    tool_name: "apply_patch",
    tool_input: { command: "*** Begin Patch\n*** Add File: .npmrc\n+x\n*** End Patch" },
  });
  return status === 0 && stdout.includes('"deny"');
}

const AGENTS: { harness: HarnessKind; label: string }[] = [
  { harness: "antigravity", label: "Antigravity" },
  { harness: "claude", label: "Claude Code" },
  { harness: "codex", label: "Codex CLI" },
];

/** Names of the agents whose hook denies, and of those whose hook does not. */
interface HookResults {
  working: string[];
  broken: string[];
}

/** Run every installed hook with commands that it must deny. */
function tryInstalledHooks(
  homeDir: string,
  platform: NodeJS.Platform,
  startProgram: StartProgram,
): HookResults {
  const working: string[] = [];
  const broken: string[] = [];
  for (const { harness, label } of AGENTS) {
    const commandLine = installedHookCommand(harness, homeDir);
    if (!commandLine) continue;
    const runHook: RunHook = (payload) =>
      launchHook(harness, commandLine, JSON.stringify(payload), platform, startProgram);
    const works = deniesDirectNpm(harness, runHook) && (harness !== "codex" || deniesCodexPatch(runHook));
    (works ? working : broken).push(label);
  }
  return { working, broken };
}

function checkInstalledHooks({ working, broken }: HookResults): DoctorCheckResult {
  const name = "Installed harness hooks (live probe)";
  if (broken.length > 0) {
    return {
      name,
      status: "fail",
      summary: `Hook failed live bypass probe for: ${broken.join(", ")}`,
      detail: working.length > 0 ? `Working: ${working.join(", ")}` : undefined,
      remediation:
        "Re-run 'safe-chain-guard install --all' " +
        "so hook commands point to a valid Node & dist/cli.js path.",
    };
  }
  if (working.length > 0) {
    return {
      name,
      status: "pass",
      summary: `Verified live deny response for: ${working.join(", ")}`,
      detail: working.includes("Codex CLI")
        ? "Codex also needs your approval, which doctor cannot check: " +
          "approve both hooks with '/hooks' after every install."
        : undefined,
    };
  }
  return {
    name,
    status: "warn",
    summary: "No harness hooks installed yet",
    remediation: "Run 'safe-chain-guard install --antigravity --claude --codex' (or --dry-run first).",
  };
}

// --- The report ---

export function runDoctor(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  machine: Machine = thisMachine(),
): DoctorReport {
  const safeChain = detectSafeChainInstall(homeDir, platform);
  const isWindows = platform === "win32";
  const checks = [
    checkBinary(safeChain),
    checkShims(safeChain, platform),
    ...(isWindows ? checkWindowsShells(safeChain, machine) : checkUnixShell(machine)),
    checkInstalledHooks(tryInstalledHooks(homeDir, platform, machine.startProgram)),
    isWindows ? checkPosixShimsUpToDate(safeChain) : null,
    checkClaudeToolCoverage(homeDir),
  ].filter((check) => check !== null);

  return { platform, safeChain, checks, healthy: checks.every((check) => check.status !== "fail") };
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

const BADGES: Record<DoctorCheckResult["status"], { color: string; text: string }> = {
  pass: { color: ANSI.green, text: "[PASS]" },
  warn: { color: ANSI.yellow, text: "[WARN]" },
  fail: { color: ANSI.red, text: "[FAIL]" },
};

const HEALTHY = "Overall: Safe Chain binary + shims are ready for safe-chain-guard hybrid enforcement.";
const UNHEALTHY =
  "Overall: Action required — resolve FAIL checks above (guard fails closed on missing/broken setup).";

function terminalWantsColor(): boolean {
  if ("NO_COLOR" in process.env) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(process.stdout.isTTY);
}

export function formatDoctorReport(report: DoctorReport, options: FormatDoctorOptions = {}): string {
  const useColor = options.color ?? terminalWantsColor();
  const paint = (code: string, text: string): string => (useColor ? `${code}${text}${ANSI.reset}` : text);

  const lines = [
    paint(`${ANSI.bold}${ANSI.cyan}`, `safe-chain-guard doctor (${report.platform})`),
    paint(ANSI.dim, "=".repeat(48)),
  ];
  for (const { name, status, summary, detail, remediation } of report.checks) {
    const badge = paint(`${ANSI.bold}${BADGES[status].color}`, BADGES[status].text);
    lines.push(`${badge} ${paint(ANSI.bold, name)}: ${summary}`);
    if (detail) lines.push(`       ${paint(ANSI.dim, `Detail: ${detail}`)}`);
    if (remediation) lines.push(`       ${paint(ANSI.cyan, "Fix:")}    ${remediation}`);
  }
  lines.push("", report.healthy ? paint(ANSI.green, HEALTHY) : paint(ANSI.red, UNHEALTHY));
  return lines.join("\n");
}
