/** Do the installed hooks really deny? Starts each one like its agent does, with commands it must deny. */
import { AGENTS } from "../installer/agents.ts";
import type { DoctorCheckResult, HarnessKind } from "../types.ts";
import { installedHookCommand } from "./hook-settings.ts";
import type { ProgramResult, StartProgram } from "./machine.ts";
import { launchHook } from "./machine.ts";

const HARNESSES: HarnessKind[] = ["antigravity", "claude", "codex"];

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

/** Names of the agents whose hook denies, and of those whose hook does not. */
interface HookResults {
  working: string[];
  broken: string[];
}

/** Run every installed hook with commands that it must deny. */
export function tryInstalledHooks(
  homeDir: string,
  platform: NodeJS.Platform,
  startProgram: StartProgram,
): HookResults {
  const working: string[] = [];
  const broken: string[] = [];
  for (const harness of HARNESSES) {
    const commandLine = installedHookCommand(harness, homeDir);
    if (!commandLine) continue;
    const runHook: RunHook = (payload) =>
      launchHook(harness, commandLine, JSON.stringify(payload), platform, startProgram);
    const works = deniesDirectNpm(harness, runHook) && (harness !== "codex" || deniesCodexPatch(runHook));
    (works ? working : broken).push(AGENTS[harness].label);
  }
  return { working, broken };
}

export function checkInstalledHooks({ working, broken }: HookResults): DoctorCheckResult {
  const name = "Installed harness hooks (live probe)";
  if (broken.length > 0) {
    return {
      name,
      status: "fail",
      summary: `Hook failed live bypass probe for: ${broken.join(", ")}`,
      detail: working.length > 0 ? `Working: ${working.join(", ")}` : undefined,
      remediation:
        "Re-run 'safe-chain-guard install --all' " +
        "so hook commands point to a valid Node & dist/cli.js path.",
    };
  }
  if (working.length > 0) {
    return {
      name,
      status: "pass",
      summary: `Verified live deny response for: ${working.join(", ")}`,
      detail: working.includes("Codex CLI")
        ? "Codex also needs your approval, which doctor cannot check: " +
          "approve both hooks with '/hooks' after every install."
        : undefined,
    };
  }
  return {
    name,
    status: "warn",
    summary: "No harness hooks installed yet",
    remediation: "Run 'safe-chain-guard install --antigravity --claude --codex' (or --dry-run first).",
  };
}
