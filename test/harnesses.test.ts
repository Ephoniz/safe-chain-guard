import assert from "node:assert/strict";
import test from "node:test";
import { formatHookOutput, inferShellFlavor, parseHookInput } from "../src/harnesses.ts";
import { evaluateCommand } from "../src/policy.ts";
import type { SafeChainInstallInfo } from "../src/types.ts";

const WIN_INFO: SafeChainInstallInfo = {
  hasBinary: true,
  hasShims: true,
  binDir: "C:\\Users\\Dev\\.safe-chain\\bin",
  shimsDir: "C:\\Users\\Dev\\.safe-chain\\shims",
  binaryPath: "C:\\Users\\Dev\\.safe-chain\\bin\\safe-chain.exe",
  availableShims: ["npm", "pip"],
};

test("Antigravity adapter parses toolCall.args.CommandLine and emits strict protojson overwrite/deny", () => {
  const stdin = {
    hookEventName: "PreToolUse",
    toolCall: {
      id: "toolu_01",
      name: "run_command",
      args: { CommandLine: "npm install express", WaitMsBeforeAsync: 5000 },
    },
  };
  const parsed = parseHookInput(stdin);
  assert.equal(parsed.harness, "antigravity");
  assert.equal(parsed.command, "npm install express");
  assert.equal(inferShellFlavor("antigravity", "win32"), "powershell");

  const rewriteDecision = evaluateCommand(parsed.command!, {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: WIN_INFO,
  });
  const out = formatHookOutput(parsed, rewriteDecision);
  assert.equal(out.decision, "allow");
  assert.deepEqual(Object.keys(out).sort(), ["decision", "overwrite", "reason"]);
  const overwrite = out.overwrite as Record<string, unknown>;
  assert.equal(typeof overwrite.CommandLine, "string");
  assert.ok((overwrite.CommandLine as string).includes(".safe-chain\\shims"));

  const denyDecision = evaluateCommand('"C:\\Program Files\\nodejs\\npm.cmd" install express', {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: WIN_INFO,
  });
  const denyOut = formatHookOutput(parsed, denyDecision);
  assert.equal(denyOut.decision, "deny");
  assert.equal(typeof denyOut.reason, "string");
  assert.equal("overwrite" in denyOut, false);
});

test("Claude Code adapter preserves sibling tool_input fields inside updatedInput", () => {
  const stdin = {
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: {
      command: "npm install express",
      description: "Install express",
      timeout: 30000,
    },
  };
  const parsed = parseHookInput(stdin);
  assert.equal(parsed.harness, "claude");
  assert.equal(inferShellFlavor("claude", "win32"), "bash");

  const decision = evaluateCommand(parsed.command!, {
    mode: "hybrid",
    platform: "win32",
    shell: "bash",
    safeChainInfo: WIN_INFO,
  });
  const out = formatHookOutput(parsed, decision) as {
    hookSpecificOutput: {
      hookEventName: string;
      permissionDecision: string;
      updatedInput: Record<string, unknown>;
    };
  };

  assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(out.hookSpecificOutput.permissionDecision, "allow");
  assert.equal(out.hookSpecificOutput.updatedInput.description, "Install express");
  assert.equal(out.hookSpecificOutput.updatedInput.timeout, 30000);
  assert.match(out.hookSpecificOutput.updatedInput.command as string, /export PATH=/);
});

test("Codex CLI adapter emits permissionDecision deny on explicit bypass", () => {
  const stdin = {
    turn_id: "turn_123",
    tool_name: "Bash",
    tool_input: {
      command: "\\npm install express",
    },
  };
  const parsed = parseHookInput(stdin);
  assert.equal(parsed.harness, "codex");

  const decision = evaluateCommand(parsed.command!, {
    mode: "hybrid",
    platform: "linux",
    shell: "bash",
    safeChainInfo: WIN_INFO,
  });
  const out = formatHookOutput(parsed, decision) as {
    hookSpecificOutput: {
      hookEventName: string;
      permissionDecision: string;
      permissionDecisionReason: string;
    };
  };

  assert.equal(out.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(out.hookSpecificOutput.permissionDecision, "deny");
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /bypass/i);
});
