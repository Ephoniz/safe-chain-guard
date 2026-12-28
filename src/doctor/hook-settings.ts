/** The hooks of the guard that are in the settings of each agent. */
import { AGENTS, getConfigPath } from "../installer/agents.ts";
import type { Settings } from "../installer/settings-file.ts";
import { readSettings } from "../installer/settings-file.ts";
import type { InstalledHook } from "../installer/settings-format.ts";
import { SETTINGS_FORMATS } from "../installer/settings-format.ts";
import type { DoctorCheckResult, HarnessKind } from "../types.ts";

export interface AgentHooks {
  harness: HarnessKind;
  /** Empty when the guard is not installed for this agent, or its settings cannot be read. */
  hooks: InstalledHook[];
  /** Something in the settings that stops every hook. */
  problem: DoctorCheckResult | null;
}

/** The setting that turns off every hook of this agent, when it is there. */
function findOffSwitch(harness: HarnessKind, settings: Settings): string | null {
  const ownEntry = settings["safe-chain-guard"] as { enabled?: unknown } | null | undefined;
  if (harness === "claude" && settings.disableAllHooks === true) return '"disableAllHooks": true';
  if (harness === "antigravity" && ownEntry?.enabled === false) return '"enabled": false';
  return null;
}

export function readAgentHooks(harness: HarnessKind, homeDir: string): AgentHooks {
  const file = getConfigPath(harness, homeDir);
  const failure = { name: `${AGENTS[harness].label} settings`, status: "fail" } as const;
  let settings: Settings;
  try {
    settings = readSettings(file);
  } catch (err) {
    const problem: DoctorCheckResult = {
      ...failure,
      summary: `Could not read ${file}: ${(err as Error).message}`,
      detail: "Most likely the agent cannot read it either, and then no hook in it runs.",
      remediation: "Correct the file, then run 'safe-chain-guard doctor' again.",
    };
    return { harness, hooks: [], problem };
  }

  const hooks = SETTINGS_FORMATS[harness].installed(settings);
  const offSwitch = findOffSwitch(harness, settings);
  if (hooks.length === 0 || !offSwitch) return { harness, hooks, problem: null };
  const problem: DoctorCheckResult = {
    ...failure,
    summary: `Hooks are turned off by ${offSwitch} in ${file}`,
    detail:
      harness === "claude"
        ? "Only this file was checked: the settings of a project can turn hooks on again there, " +
          "and managed settings are separate."
        : undefined,
    remediation: "Remove that setting, then run 'safe-chain-guard doctor' again.",
  };
  return { harness, hooks, problem };
}
