import type { HarnessKind } from "../types.ts";
import { GUARD_NAME, isGuardHookCommand } from "./hook-command.ts";
import type { Settings } from "./settings-file.ts";

export interface HookGroup {
  matcher: string;
  hooks: { type: "command"; command: string; timeout: number; onFailure?: "block" }[];
}

/** How our hooks are put in the settings of an agent, and taken out again. */
interface SettingsFormat {
  /** Also replaces the hooks of an earlier install. */
  add(settings: Settings, groups: HookGroup[]): void;
  /** Returns what was missing when there was nothing to remove. */
  remove(settings: Settings): { missing: string } | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Antigravity: every program has an entry with its own name. */
const ownEntry: SettingsFormat = {
  add(settings, groups) {
    settings[GUARD_NAME] = { enabled: true, PreToolUse: groups };
  },
  remove(settings) {
    if (!(GUARD_NAME in settings)) return { missing: `'${GUARD_NAME}' entry not present` };
    delete settings[GUARD_NAME];
    return null;
  },
};

const hooksOf = (group: unknown): unknown[] =>
  isObject(group) && Array.isArray(group.hooks) ? group.hooks : [];

const isGuardHook = (hook: unknown): boolean => isObject(hook) && isGuardHookCommand(hook.command);

/** Other programs can have hooks in the same list, and even in the same group as ours. */
function withoutGuardHooks(groups: unknown[]): unknown[] {
  return groups.flatMap((group) => {
    const hooks = hooksOf(group);
    if (!hooks.some(isGuardHook)) return [group];
    const others = hooks.filter((hook) => !isGuardHook(hook));
    return others.length > 0 ? [{ ...(group as object), hooks: others }] : [];
  });
}

/** Claude Code and Codex: one list for the hooks of all programs. */
const sharedList: SettingsFormat = {
  add(settings, groups) {
    const events = isObject(settings.hooks) ? settings.hooks : {};
    const existing = Array.isArray(events.PreToolUse) ? events.PreToolUse : [];
    events.PreToolUse = [...withoutGuardHooks(existing), ...groups];
    settings.hooks = events;
  },
  remove(settings) {
    const events = settings.hooks;
    if (!isObject(events) || !Array.isArray(events.PreToolUse)) return { missing: "no PreToolUse hooks" };
    if (!events.PreToolUse.some((group) => hooksOf(group).some(isGuardHook))) {
      return { missing: `no '${GUARD_NAME}' hook found` };
    }
    events.PreToolUse = withoutGuardHooks(events.PreToolUse);
    return null;
  },
};

export const SETTINGS_FORMATS: Record<HarnessKind, SettingsFormat> = {
  antigravity: ownEntry,
  claude: sharedList,
  codex: sharedList,
};
