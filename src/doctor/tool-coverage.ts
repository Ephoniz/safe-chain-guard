/** Do the hooks run for every tool that they must see? A hook that works is no use if it never runs. */
import { AGENTS } from "../installer/agents.ts";
import type { DoctorCheckResult } from "../types.ts";
import type { AgentHooks } from "./hook-settings.ts";
import { readAgentHooks } from "./hook-settings.ts";
import { covers } from "./matchers.ts";

type ToolKind = "shell" | "files";

const KINDS: { kind: ToolKind; name: string; danger: string }[] = [
  {
    kind: "shell",
    name: "shell tool coverage",
    danger: "Package installs through these tools skip safe-chain-guard entirely.",
  },
  {
    kind: "files",
    name: "file tool coverage",
    danger: "These tools can change Safe Chain, the settings of the agent and safe-chain-guard itself.",
  },
];

function coverageOf({ harness, hooks }: AgentHooks, kind: ToolKind): { missed: string[]; unknown: string[] } {
  const missed: string[] = [];
  const unknown: string[] = [];
  for (const tool of AGENTS[harness].tools[kind]) {
    const answers = hooks.map(({ matcher }) => covers(harness, matcher, tool));
    if (answers.includes("yes")) continue;
    (answers.includes("unknown") ? unknown : missed).push(tool);
  }
  return { missed, unknown };
}

/** One result per kind of tool with a problem. Nothing when the guard is not installed for this agent. */
export function checkToolCoverage(agent: AgentHooks): DoctorCheckResult[] {
  if (agent.hooks.length === 0) return [];
  const { harness, hooks } = agent;
  const remediation = `Re-run 'safe-chain-guard install --${harness}' to update the hook matcher.`;

  return KINDS.flatMap(({ kind, name: kindName, danger }): DoctorCheckResult[] => {
    const name = `${AGENTS[harness].label} ${kindName}`;
    const { missed, unknown } = coverageOf(agent, kind);
    if (missed.length > 0) {
      const summary = `Hook does not run for: ${missed.join(", ")}`;
      return [{ name, status: "fail", summary, detail: danger, remediation }];
    }
    if (unknown.length > 0) {
      const summary = `Cannot tell whether the hook runs for: ${unknown.join(", ")}`;
      const matchers = hooks.map(({ matcher }) => JSON.stringify(matcher)).join(", ");
      return [
        {
          name,
          status: "warn",
          summary,
          detail: `Doctor cannot read one of these matchers: ${matchers}`,
          remediation,
        },
      ];
    }
    return [];
  });
}

/** Shell tools of Claude Code that the installed matchers miss (e.g. PowerShell on v0.1.0 installs). */
export function findUncoveredClaudeTools(homeDir: string): string[] {
  const claude = readAgentHooks("claude", homeDir);
  return claude.hooks.length === 0 ? [] : coverageOf(claude, "shell").missed;
}
