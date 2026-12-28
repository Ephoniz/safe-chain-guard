/** Does the protection work on this computer? Every check in `doctor/` answers one part of that question. */
import os from "node:os";
import { readAgentHooks } from "./doctor/hook-settings.ts";
import { checkLiveHooks } from "./doctor/live-hooks.ts";
import type { Machine } from "./doctor/machine.ts";
import { thisMachine } from "./doctor/machine.ts";
import { checkBinary, checkPosixShimsUpToDate, checkShims } from "./doctor/safe-chain.ts";
import { checkUnixShell, checkWindowsShells } from "./doctor/shells.ts";
import { checkToolCoverage } from "./doctor/tool-coverage.ts";
import { HARNESSES } from "./installer/agents.ts";
import { detectSafeChainInstall } from "./policy.ts";
import type { DoctorReport } from "./types.ts";

export type { Machine, StartProgram } from "./doctor/machine.ts";
export { findOnWindowsPath, launchHook } from "./doctor/machine.ts";
export type { FormatDoctorOptions } from "./doctor/report-text.ts";
export { formatDoctorReport } from "./doctor/report-text.ts";
export { findUncoveredClaudeTools } from "./doctor/tool-coverage.ts";

export function runDoctor(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
  machine: Machine = thisMachine(),
): DoctorReport {
  const safeChain = detectSafeChainInstall(homeDir, platform);
  const isWindows = platform === "win32";
  const agents = HARNESSES.map((harness) => readAgentHooks(harness, homeDir));
  const checks = [
    checkBinary(safeChain),
    checkShims(safeChain, platform),
    ...(isWindows ? checkWindowsShells(safeChain, machine) : checkUnixShell(safeChain, platform, machine)),
    ...agents.map(({ problem }) => problem),
    checkLiveHooks(agents, platform, machine.startProgram),
    isWindows ? checkPosixShimsUpToDate(safeChain) : null,
    ...agents.flatMap(checkToolCoverage),
  ].filter((check) => check !== null);

  return { platform, safeChain, checks, healthy: checks.every((check) => check.status !== "fail") };
}
