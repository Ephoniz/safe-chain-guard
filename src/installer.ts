/**
 * Puts our hooks in the settings of each agent, and takes them out again.
 *
 * - `installer/agents.ts`: the file and the tools of each agent. A new agent starts there.
 * - `installer/hook-command.ts`: the command that the agent has to run.
 * - `installer/settings-format.ts`: where that command goes in the settings.
 * - `installer/settings-file.ts`: reads and writes the file, without losing what the user has in it.
 * - `installer/mode.ts`: the mode of the hooks that are there now.
 */
import fs from "node:fs";
import os from "node:os";
import { AGENTS, getConfigPath } from "./installer/agents.ts";
import type { HookProgram } from "./installer/hook-command.ts";
import { buildHookCommand } from "./installer/hook-command.ts";
import { installedMode } from "./installer/mode.ts";
import { readSettings, type Settings, writeSettings } from "./installer/settings-file.ts";
import type { HookGroup } from "./installer/settings-format.ts";
import { SETTINGS_FORMATS } from "./installer/settings-format.ts";
import { detectSafeChainInstall, ensurePosixShims } from "./policy.ts";
import type { EnforcementMode, HarnessKind } from "./types.ts";

export { ANTIGRAVITY_FILE_MATCHER, CLAUDE_SHELL_TOOLS, getConfigPath } from "./installer/agents.ts";
export { isGuardHookCommand, quotePathArg } from "./installer/hook-command.ts";
export { modeFromAnswer } from "./installer/mode.ts";

export interface InstallOptions {
  targets: HarnessKind[];
  cliPath: string;
  /** Node.js that starts the hook. An agent can have another one on its PATH, or none. */
  nodeExecPath?: string;
  /** Without it, a reinstall keeps the current mode. */
  mode?: EnforcementMode;
  homeDir?: string;
  platform?: NodeJS.Platform;
  dryRun?: boolean;
}

export interface InstallActionResult {
  harness: HarnessKind;
  configPath: string;
  changed: boolean;
  dryRun: boolean;
  message: string;
}

/** A settings file with a mistake in it, which only the user can correct. */
export class SettingsError extends Error {}

const HOOK_TIMEOUT_SECONDS = 10;

function hookGroups(harness: HarnessKind, command: string): HookGroup[] {
  const { tools, hookFields } = AGENTS[harness];
  return [tools.shell, tools.files].map((names) => ({
    matcher: names.join("|"),
    hooks: [{ type: "command", command, timeout: HOOK_TIMEOUT_SECONDS, ...hookFields }],
  }));
}

interface AgentSettings {
  harness: HarnessKind;
  configPath: string;
  settings: Settings;
}

/** All files are read before one is written: a broken one must not leave half of the agents changed. */
function readAllSettings(targets: HarnessKind[], homeDir: string): AgentSettings[] {
  return targets.map((harness) => {
    const configPath = getConfigPath(harness, homeDir);
    try {
      return { harness, configPath, settings: readSettings(configPath) };
    } catch (error) {
      const why = (error as Error).message.replace(/\s+/g, " ");
      throw new SettingsError(`Nothing was changed, because ${configPath} could not be read: ${why}`);
    }
  });
}

/** Claude Code uses Git Bash on Windows, which needs its own shims. Returns what to say about it. */
function preparePosixShims(homeDir: string, dryRun: boolean): string {
  const safeChain = detectSafeChainInstall(homeDir, "win32");
  if (dryRun) return ` + would generate POSIX shims in ${safeChain.posixShimsDir}`;
  return ensurePosixShims(safeChain) ? ` + generated POSIX shims in ${safeChain.posixShimsDir}` : "";
}

const CODEX_NEXT_STEP =
  " (Codex skips new or changed hooks until you approve them: " +
  "review both with '/hooks' or Settings > Hooks, then start a new session.)";

export function installHooks(options: InstallOptions): InstallActionResult[] {
  const { targets, cliPath } = options;
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const dryRun = Boolean(options.dryRun);
  const program: HookProgram = {
    nodeExecPath: options.nodeExecPath ?? process.execPath,
    cliPath,
    platform,
  };
  const files = readAllSettings(targets, homeDir);
  const needsPosixShims = platform === "win32" && targets.includes("claude");
  const notes: Record<HarnessKind, string> = {
    antigravity: "",
    claude: needsPosixShims ? preparePosixShims(homeDir, dryRun) : "",
    codex: CODEX_NEXT_STEP,
  };

  return files.map(({ harness, configPath, settings }) => {
    const mode = options.mode ?? installedMode(settings);
    const command = buildHookCommand(program, harness, mode);
    SETTINGS_FORMATS[harness].add(settings, hookGroups(harness, command));
    if (!dryRun) writeSettings(configPath, settings);

    const done = dryRun ? "[dry-run] Would write" : "Installed";
    const what = `${AGENTS[harness].label} PreToolUse shell + file-protection hooks (${mode} mode)`;
    const message = `${done} ${what} in ${configPath}${notes[harness]}`;
    return { harness, configPath, changed: true, dryRun, message };
  });
}

export function uninstallHooks(
  targets: HarnessKind[],
  homeDir: string = os.homedir(),
  dryRun = false,
): InstallActionResult[] {
  return readAllSettings(targets, homeDir).map(({ harness, configPath, settings }) => {
    const skipped = (why: string): InstallActionResult => {
      return { harness, configPath, changed: false, dryRun, message: `Skipped ${harness}: ${why}.` };
    };
    if (!fs.existsSync(configPath)) return skipped(`${configPath} does not exist`);

    const nothing = SETTINGS_FORMATS[harness].remove(settings);
    if (nothing) return skipped(`${nothing.missing} in ${configPath}`);
    if (!dryRun) writeSettings(configPath, settings);

    const name = harness === "antigravity" ? "Antigravity" : harness;
    const message = `${dryRun ? "[dry-run] Would remove" : "Removed"} ${name} hook from ${configPath}`;
    return { harness, configPath, changed: true, dryRun, message };
  });
}
