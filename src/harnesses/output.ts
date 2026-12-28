import { type AgentAnswer, answerAgent } from "../policy.ts";
import type { EnforcementMode, HarnessKind, ParsedHookInput, PolicyDecision } from "../types.ts";
import { COMMAND_FIELDS } from "./input.ts";

/** Writes the answer of the policy in the format that each agent expects from its hooks. */

type Json = Record<string, unknown>;
type Rewrite = Extract<AgentAnswer, { action: "rewrite" }>;

/** The JSON for the agent, or null when the guard has nothing to say about this call. */
export function formatHookOutput(
  input: ParsedHookInput,
  decision: PolicyDecision,
  mode: EnforcementMode = "hybrid",
): Json | null {
  const answer = answerAgent(input, decision, mode);
  if (answer.action === "pass") return null;
  if (answer.action === "deny") return formatDenyOutput(input.harness, answer.reason);
  return input.harness === "antigravity"
    ? formatAntigravityRewrite(input, answer)
    : formatClaudeOrCodexRewrite(input, answer);
}

export function formatDenyOutput(harness: HarnessKind, reason: string): Json {
  if (harness === "antigravity") return { decision: "deny", reason };
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

function formatAntigravityRewrite(input: ParsedHookInput, { permission, reason, command }: Rewrite): Json {
  const overwrite = rewriteFields(input.rawArgs, "CommandLine", input.command, command);
  return { decision: permission, reason, overwrite };
}

function formatClaudeOrCodexRewrite(input: ParsedHookInput, { permission, reason, command }: Rewrite): Json {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      ...(permission && { permissionDecision: permission, permissionDecisionReason: reason }),
      // The agent replaces the whole input, so the other fields go back unchanged
      updatedInput: {
        ...input.rawToolInput,
        ...rewriteFields(input.rawToolInput, "command", input.command, command),
      },
    },
  };
}

/** The new command, for every field that held the old one. */
function rewriteFields(fields: Json | undefined, usual: string, old: string | null, command: string): Json {
  const used = COMMAND_FIELDS.filter((name) => old !== null && fields?.[name] === old);
  return Object.fromEntries((used.length > 0 ? used : [usual]).map((name) => [name, command]));
}
