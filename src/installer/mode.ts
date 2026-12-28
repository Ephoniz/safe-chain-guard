import type { EnforcementMode } from "../types.ts";
import { isGuardHookCommand } from "./hook-command.ts";
import type { Settings } from "./settings-file.ts";

/** Answer to the question of `install`. `undefined` keeps the current mode. */
export function modeFromAnswer(answer: string): EnforcementMode | undefined | "unknown" {
  const modes: Record<string, EnforcementMode | undefined> = { "": undefined, "1": "hybrid", "2": "safe" };
  const key = answer.trim();
  return Object.hasOwn(modes, key) ? modes[key] : "unknown";
}

/** The mode of the hooks that are installed now: a reinstall without `--mode` must not drop a stricter one. */
export function installedMode(settings: Settings): EnforcementMode {
  const commands: string[] = [];
  // `stringify` visits every value, wherever an older version or the user has put our hook
  JSON.stringify(settings, (key, value: unknown) => {
    if (key === "command" && isGuardHookCommand(value)) commands.push(value);
    return value;
  });
  const isInstalled = (mode: EnforcementMode): boolean =>
    commands.some((command) => new RegExp(` --mode[ =]${mode}\\b`).test(command));
  return (["strict", "safe"] as const).find(isInstalled) ?? "hybrid";
}
