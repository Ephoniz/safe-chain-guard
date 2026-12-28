/** Everything that doctor asks from the computer: which programs it starts, and how. */
import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessKind } from "../types.ts";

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

export function thisMachine(): Machine {
  return { startProgram: spawnSync, fileExists: fs.existsSync, envPath: process.env.PATH ?? "" };
}

/** Windows looks for programs in the current folder first, and `doctor` may run inside any repository. */
function system32(...parts: string[]): string {
  return path.win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);
}

export const WINDOWS_POWERSHELL = system32("WindowsPowerShell", "v1.0", "powershell.exe");
const CMD = system32("cmd.exe");

export interface ProgramResult {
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
export function lookUp(machine: Machine, file: string, args: string[]): { ok: boolean; location: string } {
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
