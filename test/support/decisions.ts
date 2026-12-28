import assert from "node:assert/strict";
import { evaluateCommand } from "../../src/policy.ts";
import type { PolicyDecision, PolicyOptions } from "../../src/types.ts";
import { answerTo } from "./agents.ts";
import { LINUX } from "./computers.ts";
import { shorten } from "./lists.ts";

type PolicyAction = PolicyDecision["action"];

/** What the agents are told, when the user chose nothing special in the agent or in the guard. */
const HEARD = {
  allow: { claude: "pass", codex: "pass" },
  deny: { claude: "deny", codex: "deny" },
  rewrite: { claude: "ask", codex: "allow" },
  /** Codex does not show hooks what is typed into an open shell, so it may not start one. */
  openShell: { claude: "pass", codex: "deny" },
} as const;

/**
 * What the guard decides about a command: `allow` it without a word, `deny` it, or `rewrite` it so that
 * Safe Chain sees it. The agents must also hear it, or the decision would be worth nothing.
 */
export function decide(command: string, computer: PolicyOptions = LINUX): PolicyAction {
  const decision = evaluateCommand(command, computer);
  const { action, analysis } = decision;
  const tool = computer.shell === "powershell" ? "PowerShell" : "Bash";
  const heard = {
    claude: answerTo(decision, command, { agent: "claude", tool }).decision,
    codex: answerTo(decision, command, { agent: "codex", tool }).decision,
  };
  const opensShell = action === "allow" && analysis?.opensInteractiveShell;
  assert.deepEqual(heard, HEARD[opensShell ? "openShell" : action], shorten(command));
  return action;
}

/** Every command gets this decision. A failure lists the commands that got another one. */
export function expectAll(expected: PolicyAction, commands: string[], computer?: PolicyOptions): void {
  assert.deepEqual(
    commands.map((command) => `${decide(command, computer)}: ${shorten(command)}`),
    commands.map((command) => `${expected}: ${shorten(command)}`),
  );
}

/** No command gets this decision. */
export function expectNone(unwanted: PolicyAction, commands: string[], computer?: PolicyOptions): void {
  assert.deepEqual(commands.filter((command) => decide(command, computer) === unwanted).map(shorten), []);
}
