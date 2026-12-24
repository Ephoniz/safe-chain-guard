import type {
  HarnessKind,
  ParsedHookInput,
  PolicyDecision,
  ShellFlavor,
} from "./types.ts";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function extractPathsFromPatchText(patchText: string): string[] {
  const paths: string[] = [];
  const regex = /^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(patchText)) !== null) {
    const p = match[1]?.trim();
    if (p) paths.push(p);
  }
  return paths;
}

function extractFilePathsFromArgs(args: Record<string, unknown>): string[] {
  const paths: string[] = [];
  for (const key of [
    "Path",
    "path",
    "file_path",
    "filePath",
    "notebook_path",
    "notebookPath",
    "target_file",
    "TargetFile",
  ]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      paths.push(val.trim());
    }
  }
  if (Array.isArray(args.edits)) {
    for (const item of args.edits) {
      if (isRecord(item) && typeof item.path === "string" && item.path.trim()) {
        paths.push(item.path.trim());
      }
    }
  }
  for (const patchKey of ["patch", "input", "diff"]) {
    const val = args[patchKey];
    if (typeof val === "string" && val.includes("*** ")) {
      paths.push(...extractPathsFromPatchText(val));
    }
  }
  return [...new Set(paths)];
}

function extractCommandsFromArgs(args: Record<string, unknown>): string[] {
  const cmds: string[] = [];
  if (typeof args.CommandLine === "string") {
    cmds.push(args.CommandLine);
  } else if (typeof args.command === "string") {
    cmds.push(args.command);
  } else if (typeof args.cmd === "string") {
    cmds.push(args.cmd);
  }
  // Support batch shell tools like `mcp_agy-fast_fast_run_checks` ({ commands: [{ command }] }) (H1 #5)
  if (Array.isArray(args.commands)) {
    for (const item of args.commands) {
      if (typeof item === "string" && item.trim()) {
        cmds.push(item);
      } else if (isRecord(item) && typeof item.command === "string" && item.command.trim()) {
        cmds.push(item.command);
      }
    }
  }
  return cmds;
}

/**
 * Parse a PreToolUse JSON payload from Antigravity, Claude Code, or Codex CLI.
 */
export function parseHookInput(
  payload: unknown,
  forcedHarness?: HarnessKind,
): ParsedHookInput {
  if (!isRecord(payload)) {
    return {
      harness: forcedHarness ?? "claude",
      toolName: "",
      commands: [],
      command: null,
      filePaths: [],
    };
  }

  const cwd = typeof payload.cwd === "string" && payload.cwd.trim() ? payload.cwd.trim() : undefined;

  // Antigravity format
  if (forcedHarness === "antigravity" || isRecord(payload.toolCall)) {
    const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {};
    const toolName = typeof toolCall.name === "string" ? toolCall.name : "";
    const args = isRecord(toolCall.args) ? toolCall.args : {};
    const commands = extractCommandsFromArgs(args);
    const command = commands[0] ?? null;
    const filePaths = commands.length === 0 ? extractFilePathsFromArgs(args) : [];
    const argsCwd = typeof args.cwd === "string" && args.cwd.trim() ? args.cwd.trim() : cwd;

    return {
      harness: "antigravity",
      toolName,
      commands,
      command,
      filePaths,
      cwd: argsCwd,
      rawArgs: args,
    };
  }

  // Claude Code / Codex CLI format
  const toolName =
    typeof payload.tool_name === "string"
      ? payload.tool_name
      : typeof payload.toolName === "string"
        ? payload.toolName
        : "";
  const rawToolInput = isRecord(payload.tool_input)
    ? payload.tool_input
    : isRecord(payload.toolInput)
      ? payload.toolInput
      : {};

  let commands: string[] = [];
  let filePaths: string[] = [];

  if (typeof payload.tool_input === "string") {
    filePaths = extractPathsFromPatchText(payload.tool_input);
  } else {
    commands = extractCommandsFromArgs(rawToolInput);
    if (commands.length === 0) {
      filePaths = extractFilePathsFromArgs(rawToolInput);
    }
  }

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
    commands,
    command: commands[0] ?? null,
    filePaths,
    cwd,
    rawToolInput,
  };
}

export function inferShellFlavor(
  harness: HarnessKind,
  platform: NodeJS.Platform = process.platform,
  toolName = "",
): ShellFlavor {
  // Claude Code has a separate PowerShell tool (on by default on Windows for most accounts).
  if (toolName.toLowerCase() === "powershell") {
    return "powershell";
  }
  if (harness === "claude") {
    return "bash";
  }
  return platform === "win32" ? "powershell" : "bash";
}

export function formatDenyOutput(
  harness: HarnessKind,
  reason: string,
): Record<string, unknown> {
  if (harness === "antigravity") {
    return {
      decision: "deny",
      reason,
    };
  }
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    },
  };
}

/**
 * Serialize a PolicyDecision into the exact PreToolUse stdout JSON contract.
 *
 * - Returns `null` on benign pass-through (empty stdout no-op, L1).
 * - Antigravity & Claude Code (`ask` mode): permit rewriting pure installs OR
 *   pure installs piped into safe read-only output sinks (`tail`, `head`, `Select-Object`) (M1).
 * - Codex CLI (`allow` mode): ONLY permits rewriting strictly `isPurePackageCommand` (B3).
 */
export function formatHookOutput(
  input: ParsedHookInput,
  decision: PolicyDecision,
): Record<string, unknown> | null {
  if (decision.action === "allow") {
    return null;
  }

  if (decision.action === "deny") {
    return formatDenyOutput(
      input.harness,
      decision.reason ?? "[safe-chain-guard] Blocked by Safe Chain policy.",
    );
  }

  const isPure = Boolean(decision.analysis?.isPurePackageCommand);
  const isSafePiped = Boolean(decision.analysis?.isPureWithSafeOutputPipe);
  const rewriteAllowed = input.harness === "codex" ? isPure : isPure || isSafePiped;

  if (!rewriteAllowed) {
    return formatDenyOutput(
      input.harness,
      "[safe-chain-guard] Blocked compound command mixing a package install with non-package-manager commands. " +
        "Run the package installation as its own command so safe-chain-guard can wrap it without altering permissions on other commands.",
    );
  }

  if (!decision.rewrittenCommand) {
    return formatDenyOutput(
      input.harness,
      "[safe-chain-guard] Internal policy error: missing rewritten command.",
    );
  }

  if (input.harness === "antigravity") {
    const argKey =
      input.rawArgs && typeof input.rawArgs.command === "string" && typeof input.rawArgs.CommandLine !== "string"
        ? "command"
        : "CommandLine";
    return {
      decision: "ask",
      reason: decision.reason ?? "[safe-chain-guard] Enforced Aikido Safe Chain PATH.",
      overwrite: {
        [argKey]: decision.rewrittenCommand,
      },
    };
  }

  const cmdKey =
    input.rawToolInput && typeof input.rawToolInput.cmd === "string" && typeof input.rawToolInput.command !== "string"
      ? "cmd"
      : "command";

  const permissionDecision = input.harness === "codex" ? "allow" : "ask";

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision,
      permissionDecisionReason:
        decision.reason ?? "[safe-chain-guard] Enforced Aikido Safe Chain PATH.",
      updatedInput: {
        ...(input.rawToolInput ?? {}),
        [cmdKey]: decision.rewrittenCommand,
      },
    },
  };
}
