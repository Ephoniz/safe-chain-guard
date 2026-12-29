/** Do the installed hooks really deny? Starts each one like its agent does, with commands it must deny. */
import { AGENTS } from "../installer/agents.ts";
import type { DoctorCheckResult, HarnessKind } from "../types.ts";
import type { AgentHooks } from "./hook-settings.ts";
import type { ProgramResult, StartProgram } from "./machine.ts";
import { launchHook } from "./machine.ts";

type RunHook = (payload: object) => ProgramResult;

/** The decision in the answer of a hook. Undefined when it crashed, said nothing or wrote no JSON. */
function readDecision(harness: HarnessKind, { status, stdout }: ProgramResult): unknown {
  if (status !== 0) return undefined;
  try {
    const answer = JSON.parse(stdout) as {
      decision?: unknown;
      hookSpecificOutput?: { permissionDecision?: unknown };
    };
    return harness === "antigravity" ? answer.decision : answer.hookSpecificOutput?.permissionDecision;
  } catch {
    return undefined;
  }
}

/** Calling npm by its full path skips the shims, so a working hook must deny it. */
function deniesDirectNpm(harness: HarnessKind, runHook: RunHook): boolean {
  const command = "/usr/bin/npm install safe-chain-test";
  const payload =
    harness === "antigravity"
      ? {
          hookEventName: "PreToolUse",
          toolCall: { name: "run_command", args: { CommandLine: command } },
        }
      : { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command } };
  return readDecision(harness, runHook(payload)) === "deny";
}

/** Codex sends patches in `command`: check that the hook reads them as file edits. */
function deniesCodexPatch(runHook: RunHook): boolean {
  const { status, stdout } = runHook({
    hook_event_name: "PreToolUse",
    tool_name: "apply_patch",
    tool_input: { command: "*** Begin Patch\n*** Add File: .npmrc\n+x\n*** End Patch" },
  });
  return status === 0 && stdout.includes('"deny"');
}

/** Starts every hook command of one agent. An old one that no longer starts must not hide behind a new one. */
function allHooksDeny(
  { harness, hooks }: AgentHooks,
  platform: NodeJS.Platform,
  startProgram: StartProgram,
): boolean {
  const commandLines = [...new Set(hooks.map(({ command }) => command))];
  return commandLines.every((commandLine) => {
    const runHook: RunHook = (payload) =>
      launchHook(harness, commandLine, JSON.stringify(payload), platform, startProgram);
    return deniesDirectNpm(harness, runHook) && (harness !== "codex" || deniesCodexPatch(runHook));
  });
}

/** What can still keep a working hook from running. Doctor cannot check it, so a PASS has to say it. */
const NOT_CHECKED: Partial<Record<HarnessKind, string>> = {
  claude:
    "Claude Code: only ~/.claude/settings.json was checked. " +
    'The settings of a project or of your organisation can still turn hooks off ("disableAllHooks").',
  codex:
    "Codex also needs your approval, which doctor cannot check: " +
    "approve both hooks with '/hooks' after every install.",
};

const labels = (agents: AgentHooks[]): string =>
  agents.map(({ harness }) => AGENTS[harness].label).join(", ");

/** Null when nothing could be started because the settings already failed another check. */
export function checkLiveHooks(
  agents: AgentHooks[],
  platform: NodeJS.Platform,
  startProgram: StartProgram,
): DoctorCheckResult | null {
  const name = "Installed harness hooks (live probe)";
  const tried = agents.filter(({ hooks, problem }) => hooks.length > 0 && !problem);
  const working = tried.filter((agent) => allHooksDeny(agent, platform, startProgram));
  const broken = tried.filter((agent) => !working.includes(agent));

  if (broken.length > 0) {
    return {
      name,
      status: "fail",
      summary: `Hook failed live bypass probe for: ${labels(broken)}`,
      detail: working.length > 0 ? `Working: ${labels(working)}` : undefined,
      remediation:
        "Re-run 'safe-chain-guard install --all' " +
        "so hook commands point to a valid Node & dist/cli.js path.",
    };
  }
  if (working.length > 0) {
    return {
      name,
      status: "pass",
      summary: `Verified live deny response for: ${labels(working)}`,
      detail: working.flatMap(({ harness }) => NOT_CHECKED[harness] ?? []).join(" ") || undefined,
    };
  }
  if (agents.some(({ problem }) => problem)) return null;
  return {
    name,
    status: "warn",
    summary: "No harness hooks installed yet",
    remediation: "Run 'safe-chain-guard install --antigravity --claude --codex' (or --dry-run first).",
  };
}
