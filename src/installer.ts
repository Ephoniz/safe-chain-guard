import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectSafeChainInstall, ensurePosixShims } from "./policy.ts";
import type { EnforcementMode, HarnessKind } from "./types.ts";

export interface InstallOptions {
  targets: HarnessKind[];
  cliPath: string;
  /** Pin the Node executable (defaults to `process.execPath`, M3). */
  nodeExecPath?: string;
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

const GUARD_MARKER = "safe-chain-guard";

function readJsonOrEmpty(filePath: string): Record<string, unknown> {
  if (!fs.existsSync(filePath)) {
    return {};
  }
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  return parsed as Record<string, unknown>;
}

/**
 * M3 Fix: True atomic config write (temp file + backup + rename).
 */
function writeJsonAtomic(filePath: string, data: Record<string, unknown>): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const serialized = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  // Settings can hold tokens: keep the owner's permissions, and start private
  const mode = fs.existsSync(filePath) ? fs.statSync(filePath).mode & 0o777 : 0o600;
  fs.writeFileSync(tmpPath, serialized, { encoding: "utf8", mode });
  fs.chmodSync(tmpPath, mode);
  if (fs.existsSync(filePath)) {
    try {
      fs.copyFileSync(filePath, `${filePath}.bak`);
    } catch {
      // Best-effort backup
    }
  }
  fs.renameSync(tmpPath, filePath);
}

/** M2: Reject newlines and shell-expansion metacharacters ($ / % / `) in installed paths. */
export function quotePathArg(p: string): string {
  if (/[\r\n$%`]/.test(p)) {
    throw new Error(`Unsafe shell-expansion character in path: '${p}'`);
  }
  return `"${p.replace(/"/g, '\\"')}"`;
}

function buildHookCommand(
  nodeExecPath: string,
  cliPath: string,
  harness: HarnessKind,
  mode: EnforcementMode,
  platform: NodeJS.Platform,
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
    (command.includes(GUARD_MARKER) ||
      /[\\/](?:dist|src)[\\/]cli\.[jt]s"? hook --harness (?:antigravity|claude|codex)\b/.test(command))
  );
}

/** Claude Code tools that run shell commands. */
export const CLAUDE_SHELL_TOOLS = ["Bash", "PowerShell", "Monitor"] as const;

function isGuardHookGroup(entry: unknown): boolean {
  if (typeof entry !== "object" || entry === null) return false;
  const rec = entry as Record<string, unknown>;
  if (!Array.isArray(rec.hooks)) return false;
  return rec.hooks.some((h) => {
    if (typeof h !== "object" || h === null) return false;
    return isGuardHookCommand((h as Record<string, unknown>).command);
  });
}

/** Answer to the question of `install`. `undefined` keeps the current mode. */
export function modeFromAnswer(answer: string): EnforcementMode | undefined | "unknown" {
  const modes: Record<string, EnforcementMode | undefined> = { "": undefined, "1": "hybrid", "2": "safe" };
  const key = answer.trim();
  return Object.hasOwn(modes, key) ? modes[key] : "unknown";
}

/** Reinstalling without `--mode` must not drop a stricter mode. */
function installedMode(config: Record<string, unknown>): EnforcementMode {
  const commands: string[] = [];
  JSON.stringify(config, (key, value: unknown) => {
    if (key === "command" && isGuardHookCommand(value)) commands.push(value);
    return value;
  });
  const has = (mode: EnforcementMode): boolean => commands.some((c) => new RegExp(` --mode[ =]${mode}\\b`).test(c));
  return has("strict") ? "strict" : has("safe") ? "safe" : "hybrid";
}

/** Current Antigravity names, then the ones that older versions used. */
export const ANTIGRAVITY_FILE_MATCHER =
  "write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits";

/** Keep other people's hooks when they share a group with ours. */
function withoutGuardHooks(entries: unknown[]): unknown[] {
  return entries.flatMap((entry) => {
    if (!isGuardHookGroup(entry)) return [entry];
    const group = entry as { hooks: Array<{ command?: unknown } | null> };
    const others = group.hooks.filter((h) => !isGuardHookCommand(h?.command));
    return others.length > 0 ? [{ ...group, hooks: others }] : [];
  });
}

export function getConfigPath(harness: HarnessKind, homeDir: string): string {
  if (harness === "antigravity") {
    return path.join(homeDir, ".gemini", "config", "hooks.json");
  }
  if (harness === "claude") {
    return path.join(homeDir, ".claude", "settings.json");
  }
  return path.join(homeDir, ".codex", "hooks.json");
}

export function installHooks(options: InstallOptions): InstallActionResult[] {
  const homeDir = options.homeDir ?? os.homedir();
  const platform = options.platform ?? process.platform;
  const nodeExecPath = options.nodeExecPath ?? process.execPath;
  const dryRun = Boolean(options.dryRun);
  const results: InstallActionResult[] = [];

  // B2: On Windows, generate extensionless POSIX shims when installing Claude Code (Git Bash)
  let posixShimNote = "";
  if (platform === "win32" && options.targets.includes("claude")) {
    const info = detectSafeChainInstall(homeDir, platform);
    if (!dryRun && info.hasBinary && info.hasShims) {
      if (ensurePosixShims(info)) {
        posixShimNote = ` + generated POSIX shims in ${info.posixShimsDir}`;
      }
    } else if (dryRun) {
      posixShimNote = ` + would generate POSIX shims in ${info.posixShimsDir}`;
    }
  }

  for (const harness of options.targets) {
    const configPath = getConfigPath(harness, homeDir);
    const config = readJsonOrEmpty(configPath);
    const mode: EnforcementMode = options.mode ?? installedMode(config);
    const command = buildHookCommand(nodeExecPath, options.cliPath, harness, mode, platform);

    if (harness === "antigravity") {
      config[GUARD_MARKER] = {
        enabled: true,
        PreToolUse: [
          {
            matcher: "run_command|mcp_agy-fast_fast_run_checks",
            hooks: [
              {
                type: "command",
                command,
                timeout: 10,
              },
            ],
          },
          {
            matcher: ANTIGRAVITY_FILE_MATCHER,
            hooks: [
              {
                type: "command",
                command,
                timeout: 10,
              },
            ],
          },
        ],
      };

      if (!dryRun) {
        writeJsonAtomic(configPath, config);
      }
      results.push({
        harness,
        configPath,
        changed: true,
        dryRun,
        message: `${dryRun ? "[dry-run] Would write" : "Installed"} Antigravity PreToolUse shell + file-protection hooks (${mode} mode) in ${configPath}`,
      });
      continue;
    }

    const hooksObj =
      typeof config.hooks === "object" && config.hooks !== null && !Array.isArray(config.hooks)
        ? (config.hooks as Record<string, unknown>)
        : {};
    const existingPre = Array.isArray(hooksObj.PreToolUse) ? hooksObj.PreToolUse : [];
    const filtered = withoutGuardHooks(existingPre);

    const shellMatcher = harness === "claude" ? CLAUDE_SHELL_TOOLS.join("|") : "Bash";
    // Claude Code runs the tool call anyway if a hook crashes or times out, unless told otherwise.
    const failClosed = harness === "claude" ? { onFailure: "block" } : {};
    const fileMatcher = harness === "claude" ? "Write|Edit|MultiEdit|NotebookEdit" : "apply_patch";

    filtered.push(
      {
        matcher: shellMatcher,
        hooks: [
          {
            type: "command",
            command,
            timeout: 10,
            ...failClosed,
          },
        ],
      },
      {
        matcher: fileMatcher,
        hooks: [
          {
            type: "command",
            command,
            timeout: 10,
            ...failClosed,
          },
        ],
      },
    );

    hooksObj.PreToolUse = filtered;
    config.hooks = hooksObj;

    if (!dryRun) {
      writeJsonAtomic(configPath, config);
    }

    const extraHint =
      harness === "codex"
        ? " (Codex skips new or changed hooks until you approve them: review both with '/hooks' or Settings > Hooks, then start a new session.)"
        : posixShimNote;
    results.push({
      harness,
      configPath,
      changed: true,
      dryRun,
      message: `${dryRun ? "[dry-run] Would write" : "Installed"} ${harness === "claude" ? "Claude Code" : "Codex CLI"} PreToolUse shell + file-protection hooks (${mode} mode) in ${configPath}${extraHint}`,
    });
  }

  return results;
}

export function uninstallHooks(
  targets: HarnessKind[],
  homeDir: string = os.homedir(),
  dryRun = false,
): InstallActionResult[] {
  const results: InstallActionResult[] = [];

  for (const harness of targets) {
    const configPath = getConfigPath(harness, homeDir);
    if (!fs.existsSync(configPath)) {
      results.push({
        harness,
        configPath,
        changed: false,
        dryRun,
        message: `Skipped ${harness}: ${configPath} does not exist.`,
      });
      continue;
    }

    const config = readJsonOrEmpty(configPath);

    if (harness === "antigravity") {
      if (!(GUARD_MARKER in config)) {
        results.push({
          harness,
          configPath,
          changed: false,
          dryRun,
          message: `Skipped antigravity: '${GUARD_MARKER}' entry not present in ${configPath}.`,
        });
        continue;
      }
      delete config[GUARD_MARKER];
      if (!dryRun) {
        writeJsonAtomic(configPath, config);
      }
      results.push({
        harness,
        configPath,
        changed: true,
        dryRun,
        message: `${dryRun ? "[dry-run] Would remove" : "Removed"} Antigravity hook from ${configPath}`,
      });
      continue;
    }

    const hooksObj =
      typeof config.hooks === "object" && config.hooks !== null && !Array.isArray(config.hooks)
        ? (config.hooks as Record<string, unknown>)
        : null;
    if (!hooksObj || !Array.isArray(hooksObj.PreToolUse)) {
      results.push({
        harness,
        configPath,
        changed: false,
        dryRun,
        message: `Skipped ${harness}: no PreToolUse hooks in ${configPath}.`,
      });
      continue;
    }

    const present = hooksObj.PreToolUse.some(isGuardHookGroup);
    const afterList = withoutGuardHooks(hooksObj.PreToolUse);
    if (!present) {
      results.push({
        harness,
        configPath,
        changed: false,
        dryRun,
        message: `Skipped ${harness}: no '${GUARD_MARKER}' hook found in ${configPath}.`,
      });
      continue;
    }

    hooksObj.PreToolUse = afterList;
    config.hooks = hooksObj;
    if (!dryRun) {
      writeJsonAtomic(configPath, config);
    }
    results.push({
      harness,
      configPath,
      changed: true,
      dryRun,
      message: `${dryRun ? "[dry-run] Would remove" : "Removed"} ${harness} hook from ${configPath}`,
    });
  }

  return results;
}
