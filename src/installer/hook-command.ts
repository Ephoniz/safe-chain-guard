import type { EnforcementMode, HarnessKind } from "../types.ts";

/** Name of our entry in the settings of Antigravity, and part of the path of most installs. */
export const GUARD_NAME = "safe-chain-guard";

/** Refuses line breaks and what a shell expands ($, % and `): the agent starts the hook through a shell. */
export function quotePathArg(p: string): string {
  if (/[\r\n$%`]/.test(p)) {
    throw new Error(`Unsafe shell-expansion character in path: '${p}'`);
  }
  return `"${p.replace(/"/g, '\\"')}"`;
}

export interface HookProgram {
  nodeExecPath: string;
  cliPath: string;
  platform: NodeJS.Platform;
}

export function buildHookCommand(
  { nodeExecPath, cliPath, platform }: HookProgram,
  harness: HarnessKind,
  mode: EnforcementMode,
): string {
  const modeFlag = mode === "hybrid" ? "" : ` --mode ${mode}`;
  const command = `${quotePathArg(nodeExecPath)} ${quotePathArg(cliPath)} hook --harness ${harness}${modeFlag}`;
  if (harness !== "codex" || platform !== "win32") {
    return command;
  }
  // Codex on Windows runs hooks with `powershell -Command` (older versions: `cmd /C`). A command
  // that starts with a quoted path is a PowerShell syntax error, and Codex then runs the tool call
  // anyway. This form is valid in both shells.
  for (const p of [nodeExecPath, cliPath]) {
    if (/[&^|<>]/.test(p)) {
      throw new Error(`Unsupported cmd.exe character in path: '${p}'`);
    }
  }
  return `cmd /d /c call ${command}`;
}

/**
 * Recognize our own hook command. The package name is not enough: a clone in a folder with
 * another name has no "safe-chain-guard" in its path, which duplicated hooks on reinstall.
 */
export function isGuardHookCommand(command: unknown): command is string {
  return (
    typeof command === "string" &&
    (command.includes(GUARD_NAME) ||
      /[\\/](?:dist|src)[\\/]cli\.[jt]s"? hook --harness (?:antigravity|claude|codex)\b/.test(command))
  );
}
