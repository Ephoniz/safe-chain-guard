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
  posixShimsDir: "C:\\Users\\Dev\\.safe-chain\\posix-shims",
  hasPosixShims: true,
  binaryPath: "C:\\Users\\Dev\\.safe-chain\\bin\\safe-chain.exe",
  availableShims: ["npm", "npx", "pip", "pip3", "python", "python3"],
};

test("Antigravity adapter parses CommandLine, emits allow+overwrite for pure install, deny on bypass, null on benign", () => {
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

  // "allow" passes the call on to Antigravity's own permission check. "auto_approve" would skip it.
  const rewriteDecision = evaluateCommand(parsed.command!, {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: WIN_INFO,
  });
  const out = formatHookOutput(parsed, rewriteDecision);
  assert.ok(out !== null);
  assert.equal(out.decision, "allow");
  assert.deepEqual(Object.keys(out).sort(), ["decision", "overwrite", "reason"]);
  const overwrite = out.overwrite as Record<string, unknown>;
  assert.equal(typeof overwrite.CommandLine, "string");
  assert.ok((overwrite.CommandLine as string).includes(".safe-chain\\shims"));

  // Explicit bypass -> deny
  const denyDecision = evaluateCommand('"C:\\Program Files\\nodejs\\npm.cmd" install express', {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: WIN_INFO,
  });
  const denyOut = formatHookOutput(parsed, denyDecision);
  assert.ok(denyOut !== null);
  assert.equal(denyOut.decision, "deny");
  assert.equal("overwrite" in denyOut, false);

  // Benign command -> L1: null (empty stdout no-op, never auto-approves)
  const benignDecision = evaluateCommand("git status", {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: WIN_INFO,
  });
  assert.equal(formatHookOutput(parsed, benignDecision), null);
});

test("Claude Code adapter emits ask+updatedInput preserving sibling tool_input fields", () => {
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
  assert.equal(out.hookSpecificOutput.permissionDecision, "ask");
  assert.equal(out.hookSpecificOutput.updatedInput.description, "Install express");
  assert.equal(out.hookSpecificOutput.updatedInput.timeout, 30000);
  assert.match(out.hookSpecificOutput.updatedInput.command as string, /export PATH=/);
});

test("Codex CLI adapter allows pure rewrite with updatedInput and denies bypass/compound commands", () => {
  const pureStdin = {
    turn_id: "turn_123",
    tool_name: "Bash",
    tool_input: {
      command: "cd app && npm install express",
    },
  };
  const parsedPure = parseHookInput(pureStdin);
  assert.equal(parsedPure.harness, "codex");

  const pureDecision = evaluateCommand(parsedPure.command!, {
    mode: "hybrid",
    platform: "linux",
    shell: "bash",
    safeChainInfo: WIN_INFO,
  });
  const pureOut = formatHookOutput(parsedPure, pureDecision) as {
    hookSpecificOutput: {
      permissionDecision: string;
      updatedInput: Record<string, unknown>;
    };
  };
  assert.equal(pureOut.hookSpecificOutput.permissionDecision, "allow");
  assert.match(pureOut.hookSpecificOutput.updatedInput.command as string, /export PATH=/);

  const bypassDecision = evaluateCommand("\\npm install express", {
    mode: "hybrid",
    platform: "linux",
    shell: "bash",
    safeChainInfo: WIN_INFO,
  });
  const bypassOut = formatHookOutput(parsedPure, bypassDecision) as {
    hookSpecificOutput: {
      hookEventName: string;
      permissionDecision: string;
      permissionDecisionReason: string;
    };
  };
  assert.equal(bypassOut.hookSpecificOutput.hookEventName, "PreToolUse");
  assert.equal(bypassOut.hookSpecificOutput.permissionDecision, "deny");
  assert.match(bypassOut.hookSpecificOutput.permissionDecisionReason, /bypass/i);
});
