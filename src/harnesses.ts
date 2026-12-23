import type {
  HarnessKind,
  ParsedHookInput,
  PolicyDecision,
  ShellFlavor,
} from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Parse a PreToolUse JSON payload from Antigravity, Claude Code, or Codex CLI.
 * Auto-detects the harness from the payload structure unless `forcedHarness` is given.
 */
export function parseHookInput(
  payload: unknown,
  forcedHarness?: HarnessKind,
): ParsedHookInput {
  if (!isRecord(payload)) {
    return {
      harness: forcedHarness ?? "claude",
      toolName: "",
      command: null,
    };
  }

  // Antigravity format: { toolCall: { name: "run_command", args: { CommandLine: "..." } }, ... }
  if (forcedHarness === "antigravity" || isRecord(payload.toolCall)) {
    const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {};
    const toolName = typeof toolCall.name === "string" ? toolCall.name : "";
    const args = isRecord(toolCall.args) ? toolCall.args : {};
    const command =
      typeof args.CommandLine === "string"
        ? args.CommandLine
        : typeof args.command === "string"
          ? args.command
          : null;

    return {
      harness: "antigravity",
      toolName,
      command,
      rawArgs: args,
    };
  }

  // Claude Code / Codex CLI format: { tool_name: "Bash", tool_input: { command: "..." }, ... }
  const toolName =
    typeof payload.tool_name === "string"
      ? payload.tool_name
      : typeof payload.toolName === "string"
        ? payload.toolName
        : "";
  const toolInput = isRecord(payload.tool_input)
    ? payload.tool_input
    : isRecord(payload.toolInput)
      ? payload.toolInput
      : {};

  const command =
    typeof toolInput.command === "string"
      ? toolInput.command
      : typeof toolInput.cmd === "string"
        ? toolInput.cmd
        : null;

  // Distinguish Codex vs Claude when auto-detecting
  let harness: HarnessKind = forcedHarness ?? "claude";
  if (!forcedHarness) {
    if (
      typeof payload.turn_id === "string" ||
      typeof payload.codex_session_id === "string" ||
      payload.source === "codex"
    ) {
      harness = "codex";
    } else {
      harness = "claude";
    }
  }

  return {
    harness,
    toolName,
    command,
    rawToolInput: toolInput,
  };
}

/**
 * Determine which shell syntax to emit when rewriting a command for a harness.
 * - Claude Code's `Bash` tool runs Bash even on Windows (Git Bash / MSYS2).
 * - Antigravity's `run_command` runs PowerShell on Windows and Bash/sh on Unix.
 * - Codex CLI runs PowerShell on Windows and Bash on Unix.
 */
export function inferShellFlavor(
  harness: HarnessKind,
  platform: NodeJS.Platform = process.platform,
): ShellFlavor {
  if (harness === "claude") {
    return "bash";
  }
  return platform === "win32" ? "powershell" : "bash";
}

/**
 * Serialize a PolicyDecision into the exact PreToolUse stdout JSON contract
 * expected by Antigravity, Claude Code, or Codex CLI.
 */
export function formatHookOutput(
  input: ParsedHookInput,
  decision: PolicyDecision,
): Record<string, unknown> {
  if (input.harness === "antigravity") {
    if (decision.action === "deny") {
      return {
        decision: "deny",
        reason: decision.reason ?? "[safe-chain-guard] Blocked by Safe Chain policy.",
      };
    }

    if (decision.action === "rewrite" && decision.rewrittenCommand) {
      // Antigravity `overwrite` performs a shallow top-level merge into toolCall.args.
      const argKey =
        input.rawArgs && typeof input.rawArgs.command === "string" && typeof input.rawArgs.CommandLine !== "string"
          ? "command"
          : "CommandLine";
      return {
        decision: "allow",
        reason: decision.reason ?? "[safe-chain-guard] Enforced Aikido Safe Chain PATH.",
        overwrite: {
          [argKey]: decision.rewrittenCommand,
        },
      };
    }

    // Allow untouched: emit strict empty protojson object
    return {};
  }

  // Claude Code and Codex CLI share the `hookSpecificOutput` PreToolUse schema.
  if (decision.action === "deny") {
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason:
          decision.reason ?? "[safe-chain-guard] Blocked by Safe Chain policy.",
      },
    };
  }

  if (decision.action === "rewrite" && decision.rewrittenCommand) {
    // Crucial: updatedInput replaces the entire tool_input object in Claude Code & Codex,
    // so spread original fields to preserve timeout / description / etc.
    const cmdKey =
      input.rawToolInput && typeof input.rawToolInput.cmd === "string" && typeof input.rawToolInput.command !== "string"
        ? "cmd"
        : "command";
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        permissionDecisionReason:
          decision.reason ?? "[safe-chain-guard] Enforced Aikido Safe Chain PATH.",
        updatedInput: {
          ...(input.rawToolInput ?? {}),
          [cmdKey]: decision.rewrittenCommand,
        },
      },
    };
  }

  // Allow untouched: empty JSON object (no permission override, normal flow continues)
  return {};
}
