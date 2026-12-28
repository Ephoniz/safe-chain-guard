import type { EnforcementMode, ParsedHookInput, PolicyDecision } from "../types.ts";
import { COMPOUND_REASON } from "./denials.ts";

/**
 * The last step: what a decision means for the agent that asks, in the mode that the user chose. The
 * same rewrite can be impossible for one agent, and need a question for another.
 */

/** `pass`: the guard has nothing to say, and the agent's own rules apply. */
export type AgentAnswer =
  | { action: "pass" }
  | { action: "deny"; reason: string }
  | { action: "rewrite"; command: string; reason: string; permission?: "allow" | "ask" };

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

export function answerAgent(
  input: ParsedHookInput,
  decision: PolicyDecision,
  mode: EnforcementMode = "hybrid",
): AgentAnswer {
  const { analysis } = decision;
  if (decision.action === "allow") {
    const hidesInput = input.harness === "codex" && analysis?.opensInteractiveShell;
    return hidesInput ? { action: "deny", reason: INTERACTIVE_SHELL_REASON } : { action: "pass" };
  }
  if (decision.action === "deny") {
    return { action: "deny", reason: decision.reason };
  }

  const askFirst = mode === "safe" && !analysis?.isSimpleInstall;
  const problem = findRewriteProblem(input, decision, askFirst);
  if (problem) return { action: "deny", reason: problem };
  const permission = permissionFor(input, decision, askFirst);
  const { reason, rewrittenCommand: command } = decision;
  return { action: "rewrite", command, reason, ...(permission && { permission }) };
}

/** Why this agent cannot run the rewritten command, or null when it can. */
function findRewriteProblem(
  input: ParsedHookInput,
  { analysis, rewrittenCommand }: PolicyDecision,
  askFirst: boolean,
): string | null {
  if (!analysis?.isPurePackageCommand && !analysis?.isPureWithSafeOutputPipe) return COMPOUND_REASON;
  if (input.toolName === "Monitor") return MONITOR_REASON;
  if (askFirst && input.harness === "codex") return CODEX_CANNOT_ASK_REASON;
  // An agent that gets no command would run the original one
  if (!rewrittenCommand) return "[safe-chain-guard] Internal policy error: missing rewritten command.";
  return null;
}

/**
 * What to tell an agent about a rewritten install. The guard adds no prompt of its own where the user
 * has turned prompts off: Safe Chain decides there.
 *
 * - Antigravity: `allow` only passes the call on, its own permission settings still decide.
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
  { harness, permissionMode }: ParsedHookInput,
  { analysis }: PolicyDecision,
  askFirst: boolean,
): "allow" | "ask" | undefined {
  if (askFirst) return "ask";
  if (harness !== "claude" || permissionMode === "bypassPermissions") return "allow";
  if (permissionMode !== "auto") return "ask";
  return analysis?.isSimpleInstall ? "allow" : undefined;
}
