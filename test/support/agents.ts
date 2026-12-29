import assert from "node:assert/strict";
import { formatHookOutput, inferShellFlavor, parseHookInput } from "../../src/harnesses.ts";
import { answerAgent, evaluateCommand } from "../../src/policy.ts";
import type { EnforcementMode, HarnessKind, PolicyDecision, PolicyOptions } from "../../src/types.ts";
import { LINUX } from "./computers.ts";

/** What an agent sends to the hook, and what it gets back: the whole way from payload to answer. */

export const AGENTS: HarnessKind[] = ["antigravity", "claude", "codex"];

export interface ToolCall {
  /** Claude Code when nothing is said. */
  agent?: HarnessKind;
  /** The name of the tool, `Bash` when nothing is said. On Windows, Claude Code also has `PowerShell`. */
  tool?: string;
  permissionMode?: string;
  /** The mode that the user chose for the guard. */
  mode?: EnforcementMode;
  /** `LINUX` when nothing is said. */
  computer?: PolicyOptions;
}

export interface Answer {
  /** `pass`: the guard says nothing. `review`: it changes the command, and the agent's own checks decide. */
  decision: "pass" | "allow" | "ask" | "deny" | "review";
  /** The command that replaces the one of the agent. */
  command?: string;
  reason?: string;
}

type Fields = Record<string, string | undefined>;

function payloadOf(command: string, { agent, tool = "Bash", permissionMode }: ToolCall): object {
  if (agent === "antigravity") return { toolCall: { name: "run_command", args: { CommandLine: command } } };
  const mode = permissionMode === undefined ? {} : { permission_mode: permissionMode };
  return { tool_name: tool, tool_input: { command }, ...mode };
}

/** What the agent is told about a decision. */
export function answerTo(decision: PolicyDecision, command: string, call: ToolCall = {}): Answer {
  const input = parseHookInput(payloadOf(command, call), call.agent ?? "claude");
  assert.deepEqual(input.commands, [command], "the hook reads the command as it was sent");
  const output = formatHookOutput(input, answerAgent(input, decision, call.mode));
  if (output === null) return { decision: "pass" };
  if (call.agent === "antigravity") {
    const { decision: answer, reason, overwrite } = output as unknown as Answer & { overwrite?: Fields };
    return { decision: answer, reason, command: overwrite?.CommandLine };
  }
  const { hookSpecificOutput: answer } = output as { hookSpecificOutput: Fields & { updatedInput?: Fields } };
  return {
    decision: (answer.permissionDecision ?? "review") as Answer["decision"],
    reason: answer.permissionDecisionReason,
    command: answer.updatedInput?.command,
  };
}

/** What the agent is told when it wants to run a command. */
export function askGuard(command: string, call: ToolCall = {}): Answer {
  const { agent = "claude", tool = "Bash", mode, computer = LINUX } = call;
  const shell = inferShellFlavor(agent, computer.platform, tool);
  return answerTo(evaluateCommand(command, { ...computer, shell, mode }), command, call);
}

/**
 * In auto mode nobody looks at a command that the guard approves. So these commands must be noticed, and
 * then either denied or left to the checks of Claude Code itself.
 */
export function expectNotApproved(commands: string[], computer: PolicyOptions = LINUX): void {
  const tool = computer.platform === "win32" ? "PowerShell" : "Bash";
  const answers = commands.map((command) => askGuard(command, { tool, computer, permissionMode: "auto" }));
  assert.deepEqual(
    commands.filter((_, i) => !/^(?:deny|review)$/.test(answers[i]!.decision)),
    [],
  );
}
