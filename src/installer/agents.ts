import path from "node:path";
import type { HarnessKind } from "../types.ts";

/** Claude Code tools that run shell commands. */
export const CLAUDE_SHELL_TOOLS = ["Bash", "PowerShell", "Monitor"] as const;

/** Current Antigravity names, then the ones that older versions used. */
export const ANTIGRAVITY_FILE_MATCHER =
  "write_file|edit_file|write_to_file|replace_file_content|multi_replace_file_content|mcp_agy-fast_fast_apply_edits";

interface AgentSettings {
  label: string;
  /** Where the agent keeps its hooks, from the home folder. */
  file: string[];
  /** Tools that run commands, and tools that change files: the hook must see both. */
  matchers: { shell: string; files: string };
  /** Fields of a hook that only this agent knows. Codex rejects a file with unknown fields. */
  hookFields: { onFailure?: "block" };
}

export const AGENTS: Record<HarnessKind, AgentSettings> = {
  antigravity: {
    label: "Antigravity",
    file: [".gemini", "config", "hooks.json"],
    matchers: { shell: "run_command|mcp_agy-fast_fast_run_checks", files: ANTIGRAVITY_FILE_MATCHER },
    hookFields: {},
  },
  claude: {
    label: "Claude Code",
    file: [".claude", "settings.json"],
    matchers: { shell: CLAUDE_SHELL_TOOLS.join("|"), files: "Write|Edit|MultiEdit|NotebookEdit" },
    // Claude Code runs the tool call anyway if a hook crashes or times out, unless told otherwise
    hookFields: { onFailure: "block" },
  },
  codex: {
    label: "Codex CLI",
    file: [".codex", "hooks.json"],
    matchers: { shell: "Bash", files: "apply_patch" },
    hookFields: {},
  },
};

export function getConfigPath(harness: HarnessKind, homeDir: string): string {
  return path.join(homeDir, ...AGENTS[harness].file);
}
