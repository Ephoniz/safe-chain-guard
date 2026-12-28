/** The hooks in the settings of each agent. */
import fs from "node:fs";
import { CLAUDE_SHELL_TOOLS, getConfigPath, isGuardHookCommand } from "../installer.ts";
import type { DoctorCheckResult, HarnessKind } from "../types.ts";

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
export function installedHookCommand(harness: HarnessKind, homeDir: string): string | null {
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

export function checkClaudeToolCoverage(homeDir: string): DoctorCheckResult | null {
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
