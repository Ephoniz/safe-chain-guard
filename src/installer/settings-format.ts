import type { HarnessKind } from "../types.ts";
import { GUARD_NAME, isGuardHookCommand } from "./hook-command.ts";
import type { Settings } from "./settings-file.ts";

export interface HookGroup {
  matcher: string;
  hooks: { type: "command"; command: string; timeout: number; onFailure?: "block" }[];
}

/** A hook that is in the settings now. The user may have changed its matcher into anything. */
export interface InstalledHook {
  matcher: unknown;
  command: string;
}

/** Where our hooks are in the settings of an agent. */
interface SettingsFormat {
  installed(settings: Settings): InstalledHook[];
  /** Also replaces the hooks of an earlier install. */
  add(settings: Settings, groups: HookGroup[]): void;
  /** Returns what was missing when there was nothing to remove. */
  remove(settings: Settings): { missing: string } | null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asList = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** The command of a hook. Undefined when this is no hook, or one that starts nothing. */
const commandOf = (hook: unknown): string | undefined =>
  isObject(hook) && typeof hook.command === "string" ? hook.command || undefined : undefined;

/** Every command in a list of hook groups, with the matcher of its group. */
function hookCommands(groups: unknown): InstalledHook[] {
  return asList(groups)
    .filter(isObject)
    .flatMap(({ matcher, hooks }) =>
      asList(hooks)
        .map(commandOf)
        .filter((command) => command !== undefined)
        .map((command) => ({ matcher, command })),
    );
}

/** Antigravity: every program has an entry with its own name. */
const ownEntry: SettingsFormat = {
  installed(settings) {
    const entry = settings[GUARD_NAME];
    return isObject(entry) ? hookCommands(entry.PreToolUse) : [];
  },
  add(settings, groups) {
    settings[GUARD_NAME] = { enabled: true, PreToolUse: groups };
  },
  remove(settings) {
    if (!(GUARD_NAME in settings)) return { missing: `'${GUARD_NAME}' entry not present` };
    delete settings[GUARD_NAME];
    return null;
  },
};

const isGuardHook = (hook: unknown): boolean => isGuardHookCommand(commandOf(hook));

/** Other programs can have hooks in the same list, and even in the same group as ours. */
function withoutGuardHooks(groups: unknown[]): unknown[] {
  return groups.flatMap((group) => {
    const hooks = isObject(group) ? asList(group.hooks) : [];
    if (!hooks.some(isGuardHook)) return [group];
    const others = hooks.filter((hook) => !isGuardHook(hook));
    return others.length > 0 ? [{ ...(group as object), hooks: others }] : [];
  });
}

/** Claude Code and Codex: one list for the hooks of all programs. */
const sharedList: SettingsFormat = {
  installed(settings) {
    const hooks = isObject(settings.hooks) ? hookCommands(settings.hooks.PreToolUse) : [];
    return hooks.filter(({ command }) => isGuardHookCommand(command));
  },
  add(settings, groups) {
    const events = isObject(settings.hooks) ? settings.hooks : {};
    events.PreToolUse = [...withoutGuardHooks(asList(events.PreToolUse)), ...groups];
    settings.hooks = events;
  },
  remove(settings) {
    const events = settings.hooks;
    if (!isObject(events) || !Array.isArray(events.PreToolUse)) return { missing: "no PreToolUse hooks" };
    if (this.installed(settings).length === 0) return { missing: `no '${GUARD_NAME}' hook found` };
    events.PreToolUse = withoutGuardHooks(events.PreToolUse);
    return null;
  },
};

export const SETTINGS_FORMATS: Record<HarnessKind, SettingsFormat> = {
  antigravity: ownEntry,
  claude: sharedList,
  codex: sharedList,
};
