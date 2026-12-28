/** Safe Chain itself: the program, and the small scripts (shims) that take the place of npm, pip... */
import fs from "node:fs";
import path from "node:path";
import type { DoctorCheckResult, SafeChainInstallInfo } from "../types.ts";

export function checkBinary(safeChain: SafeChainInstallInfo): DoctorCheckResult {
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

/** Why this shim does not protect anything, or null when it mentions Safe Chain. */
function findShimProblem(shim: string): string | null {
  if (!fs.existsSync(shim)) return `Expected shim ${shim} does not exist.`;
  try {
    if (fs.readFileSync(shim, "utf8").toLowerCase().includes("safe-chain")) return null;
    return `${shim} does not reference 'safe-chain' — shim may have been tampered with!`;
  } catch (err) {
    return `Could not read ${shim}: ${(err as Error).message}`;
  }
}

/** Reads every file, not one per tool: with an `npm.exe` in the folder, Windows never starts `npm.cmd`. */
function findShimProblems(shimsDir: string, required: string[] = []): string[] {
  const files = fs.readdirSync(shimsDir).filter((file) => !file.startsWith("."));
  return [...new Set([...required, ...files.sort()])]
    .map((file) => findShimProblem(path.join(shimsDir, file)))
    .filter((problem) => problem !== null);
}

export function checkShims(safeChain: SafeChainInstallInfo, platform: NodeJS.Platform): DoctorCheckResult {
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
  const [problem, ...others] = findShimProblems(safeChain.shimsDir, [npmShim]);
  if (problem) {
    return {
      name,
      status: "fail",
      summary: problem,
      detail: others.join(" ") || undefined,
      remediation: "Re-run 'safe-chain setup-ci' to restore unmodified shims.",
    };
  }
  const shims = safeChain.availableShims;
  return {
    name,
    status: "pass",
    summary: `Found ${shims.length} shims, and all of them mention safe-chain`,
    detail: `${shims.join(", ")}. Doctor reads these files, it does not run them.`,
  };
}

/** Git Bash uses its own copy of the shims, which can miss tools that Safe Chain added later. */
export function checkPosixShimsUpToDate(safeChain: SafeChainInstallInfo): DoctorCheckResult | null {
  if (!safeChain.hasPosixShims) return null;
  const { posixShimsDir, posixShims = [] } = safeChain;
  const missing = safeChain.availableShims.filter((shim) => !posixShims.includes(shim));
  const problem =
    missing.length > 0
      ? `Missing in ${posixShimsDir}: ${missing.join(", ")}`
      : findShimProblems(posixShimsDir).join(" ");
  if (!problem) return null;
  return {
    name: "POSIX shims up to date",
    status: "fail",
    summary: problem,
    remediation: "Run 'safe-chain-guard install --claude' to regenerate them.",
  };
}
