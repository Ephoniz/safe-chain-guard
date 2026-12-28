/** What would an agent run when it asks for npm? Its shell does not read the profile of the user. */
import { toPosixPath } from "../policy.ts";
import type { DoctorCheckResult, SafeChainInstallInfo } from "../types.ts";
import type { Machine } from "./machine.ts";
import { findOnWindowsPath, lookUp, WINDOWS_POWERSHELL } from "./machine.ts";

const GIT_BASH_LOCATIONS = [
  "C:\\Program Files\\Git\\bin\\bash.exe",
  "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
];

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
    "Use safe-chain-guard in hybrid mode " + "OR prepend ~/.safe-chain/shims and ~/.safe-chain/bin to PATH.",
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

export function checkWindowsShells(
  safeChain: SafeChainInstallInfo,
  machine: Machine,
): (DoctorCheckResult | null)[] {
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

export function checkUnixShell(machine: Machine): DoctorCheckResult[] {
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
