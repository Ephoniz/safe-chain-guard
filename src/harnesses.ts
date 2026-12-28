import { COMPOUND_REASON } from "./policy.ts";
import type {
  EnforcementMode,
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
  // Spaces only: `\s` would run into the next line and hide the file named there
  const regex = /^\*\*\*[ \t]+(?:(?:Update|Add|Delete)[ \t]+File|Move[ \t]+to):[ \t]+(.+)$/gm;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(patchText)) !== null) {
    const p = match[1]?.trim();
    if (p) paths.push(p);
  }
  return paths;
}

function isPatchText(text: string): boolean {
  return /^\s*(?:\S+\s*)?\*\*\* Begin Patch/.test(text) || /^\*\*\*\s+(?:Update|Add|Delete)\s+File:/m.test(text);
}

/** Codex sends the patch of `apply_patch` in `command`, the same field as a shell command. */
function isPatchCall(toolName: string, args: Record<string, unknown>): boolean {
  return toolName === "apply_patch" || (typeof args.command === "string" && /^\s*\*\*\* Begin Patch/.test(args.command));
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
    "AbsolutePath",
    "destination",
  ]) {
    const val = args[key];
    if (typeof val === "string" && val.trim()) {
      paths.push(val.trim());
    }
  }
  if (Array.isArray(args.edits)) {
    for (const item of args.edits) {
      if (!isRecord(item)) continue;
      for (const key of ["path", "file_path", "filePath", "TargetFile"]) {
        const val = item[key];
        if (typeof val === "string" && val.trim()) paths.push(val.trim());
      }
    }
  }
  for (const patchKey of ["patch", "input", "diff", "command"]) {
    const val = args[patchKey];
    if (typeof val === "string" && isPatchText(val)) {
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
    const filePaths = extractFilePathsFromArgs(args);
    const givenCwd = args.Cwd ?? args.cwd;
    const argsCwd = typeof givenCwd === "string" && givenCwd.trim() ? givenCwd.trim() : cwd;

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
    commands = isPatchCall(toolName, rawToolInput) ? [] : extractCommandsFromArgs(rawToolInput);
    filePaths = extractFilePathsFromArgs(rawToolInput);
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
    ...(typeof payload.permission_mode === "string" ? { permissionMode: payload.permission_mode } : {}),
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
function rewriteDecision(input: ParsedHookInput, decision: PolicyDecision, askFirst: boolean): "allow" | "ask" | undefined {
  if (askFirst) return "ask";
  if (input.harness === "codex" || input.permissionMode === "bypassPermissions") return "allow";
  if (input.permissionMode !== "auto") return "ask";
  return decision.analysis?.isSimpleInstall ? "allow" : undefined;
}

/**
 * Serialize a PolicyDecision into the exact PreToolUse stdout JSON contract.
 * Returns `null` on benign pass-through (empty stdout no-op, L1).
 */
export function formatHookOutput(
  input: ParsedHookInput,
  decision: PolicyDecision,
  mode: EnforcementMode = "hybrid",
): Record<string, unknown> | null {
  if (decision.action === "allow") {
    if (input.harness === "codex" && decision.analysis?.opensInteractiveShell) {
      return formatDenyOutput(
        input.harness,
        "[safe-chain-guard] Blocked interactive shell: Codex does not show hooks what is typed into it later. " +
          "Run each command on its own instead.",
      );
    }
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

  if (!isPure && !isSafePiped) {
    return formatDenyOutput(input.harness, COMPOUND_REASON);
  }
  if (input.toolName === "Monitor") {
    return formatDenyOutput(
      input.harness,
      "[safe-chain-guard] Claude Code ignores rewritten commands in Monitor, so Safe Chain would not see this install. " +
        "Run it with the Bash tool instead.",
    );
  }

  const askFirst = mode === "safe" && !decision.analysis?.isSimpleInstall;
  if (askFirst && input.harness === "codex") {
    return formatDenyOutput(
      input.harness,
      "[safe-chain-guard] Safe mode: this command can run code that Safe Chain does not check, and Codex hooks cannot ask the user. " +
        "Ask the user to run it in their own terminal. Plain registry installs work.",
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
    // `allow` only passes the call on: Antigravity's own permission settings still decide
    return {
      decision: askFirst ? "ask" : "allow",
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

  const permissionDecision = rewriteDecision(input, decision, askFirst);

  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      ...(permissionDecision && {
        permissionDecision,
        permissionDecisionReason: decision.reason ?? "[safe-chain-guard] Enforced Aikido Safe Chain PATH.",
      }),
      updatedInput: {
        ...(input.rawToolInput ?? {}),
        [cmdKey]: decision.rewrittenCommand,
      },
    },
  };
}
