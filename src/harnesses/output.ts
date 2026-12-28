import { COMPOUND_REASON } from "../policy.ts";
import type { EnforcementMode, HarnessKind, ParsedHookInput, PolicyDecision } from "../types.ts";

/** Writes a decision in the format that each agent expects from its hooks. */

export function formatDenyOutput(harness: HarnessKind, reason: string): Record<string, unknown> {
  if (harness === "antigravity") return { decision: "deny", reason };
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

const INTERACTIVE_SHELL_REASON =
  "[safe-chain-guard] Blocked interactive shell: Codex does not show hooks what is typed into it later. " +
  "Run each command on its own instead.";

const MONITOR_REASON =
  "[safe-chain-guard] Claude Code ignores rewritten commands in Monitor, " +
  "so Safe Chain would not see this install. Run it with the Bash tool instead.";

const CODEX_CANNOT_ASK_REASON =
  "[safe-chain-guard] Safe mode: this command can run code that Safe Chain does not check, " +
  "and Codex hooks cannot ask the user. " +
  "Ask the user to run it in their own terminal. Plain registry installs work.";

/** Why this agent cannot run the rewritten command, or null when it can. */
function findRewriteProblem(
  input: ParsedHookInput,
  decision: PolicyDecision,
  askFirst: boolean,
): string | null {
  const { analysis } = decision;
  if (!analysis?.isPurePackageCommand && !analysis?.isPureWithSafeOutputPipe) return COMPOUND_REASON;
  if (input.toolName === "Monitor") return MONITOR_REASON;
  if (askFirst && input.harness === "codex") return CODEX_CANNOT_ASK_REASON;
  if (!decision.rewrittenCommand)
    return "[safe-chain-guard] Internal policy error: missing rewritten command.";
  return null;
}

/**
 * What to tell Claude Code or Codex about a rewritten install. The guard adds no prompt of its own
 * where the user has turned prompts off: Safe Chain decides there.
 *
 * - Codex: `allow` is the only way to rewrite. It approves nothing, Codex still applies its own
 *   sandbox and approval settings to the rewritten command.
 * - Claude Code, `bypassPermissions`: `allow`, as for any other command.
 * - Claude Code, `auto`: `allow` for what Safe Chain checks in full. The rest (`npx`, `uv run`, git
 *   packages) runs other code too, so no decision: Claude Code's own review still applies.
 * - Claude Code, other modes: `ask`.
 *
 * With `askFirst` (safe mode, for anything but a plain install) the answer is always `ask`.
 */
function permissionFor(
  input: ParsedHookInput,
  decision: PolicyDecision,
  askFirst: boolean,
): "allow" | "ask" | undefined {
  if (askFirst) return "ask";
  if (input.harness === "codex" || input.permissionMode === "bypassPermissions") return "allow";
  if (input.permissionMode !== "auto") return "ask";
  return decision.analysis?.isSimpleInstall ? "allow" : undefined;
}

/** The field to write the new command to: the one that the old command came from. */
function commandField(fields: Record<string, unknown> | undefined, usual: string, other: string): string {
  return typeof fields?.[other] === "string" && typeof fields[usual] !== "string" ? other : usual;
}

function formatAntigravityRewrite(
  input: ParsedHookInput,
  decision: PolicyDecision,
  reason: string,
  askFirst: boolean,
): Record<string, unknown> {
  return {
    // `allow` only passes the call on: Antigravity's own permission settings still decide
    decision: askFirst ? "ask" : "allow",
    reason,
    overwrite: { [commandField(input.rawArgs, "CommandLine", "command")]: decision.rewrittenCommand },
  };
}

function formatClaudeOrCodexRewrite(
  input: ParsedHookInput,
  decision: PolicyDecision,
  reason: string,
  askFirst: boolean,
): Record<string, unknown> {
  const permissionDecision = permissionFor(input, decision, askFirst);
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      ...(permissionDecision && { permissionDecision, permissionDecisionReason: reason }),
      // The agent replaces the whole input, so the other fields go back unchanged
      updatedInput: {
        ...input.rawToolInput,
        [commandField(input.rawToolInput, "command", "cmd")]: decision.rewrittenCommand,
      },
    },
  };
}

/** The JSON for the agent, or null when the guard has nothing to say about this call. */
export function formatHookOutput(
  input: ParsedHookInput,
  decision: PolicyDecision,
  mode: EnforcementMode = "hybrid",
): Record<string, unknown> | null {
  const { harness } = input;
  if (decision.action === "allow") {
    const hidesInput = harness === "codex" && decision.analysis?.opensInteractiveShell;
    return hidesInput ? formatDenyOutput(harness, INTERACTIVE_SHELL_REASON) : null;
  }
  if (decision.action === "deny") {
    return formatDenyOutput(harness, decision.reason ?? "[safe-chain-guard] Blocked by Safe Chain policy.");
  }

  const askFirst = mode === "safe" && !decision.analysis?.isSimpleInstall;
  const problem = findRewriteProblem(input, decision, askFirst);
  if (problem) return formatDenyOutput(harness, problem);

  const reason = decision.reason ?? "[safe-chain-guard] Enforced Aikido Safe Chain PATH.";
  const format = harness === "antigravity" ? formatAntigravityRewrite : formatClaudeOrCodexRewrite;
  return format(input, decision, reason, askFirst);
}
