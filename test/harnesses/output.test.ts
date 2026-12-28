import assert from "node:assert/strict";
import test from "node:test";
import { formatHookOutput, inferShellFlavor, parseHookInput } from "../../src/harnesses.ts";
import { evaluateCommand } from "../../src/policy.ts";
import type { PolicyDecision } from "../../src/types.ts";
import { askGuard } from "../support/agents.ts";
import { LINUX, WINDOWS } from "../support/computers.ts";

/** What the agents get back. Each one has a format of its own. */

test("Antigravity gets the new command in overwrite, a denial without one, and nothing for harmless commands", () => {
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
  const rewriteDecision = evaluateCommand(parsed.command!, WINDOWS);
  const out = formatHookOutput(parsed, rewriteDecision);
  assert.ok(out !== null);
  assert.equal(out.decision, "allow");
  assert.deepEqual(Object.keys(out).sort(), ["decision", "overwrite", "reason"]);
  const overwrite = out.overwrite as Record<string, unknown>;
  assert.equal(typeof overwrite.CommandLine, "string");
  assert.ok((overwrite.CommandLine as string).includes(".safe-chain\\shims"));

  const denyDecision = evaluateCommand('"C:\\Program Files\\nodejs\\npm.cmd" install express', WINDOWS);
  const denyOut = formatHookOutput(parsed, denyDecision);
  assert.ok(denyOut !== null);
  assert.equal(denyOut.decision, "deny");
  assert.equal("overwrite" in denyOut, false);

  // Not even an approval: Antigravity then asks as if there were no hook
  const benignDecision = evaluateCommand("git status", WINDOWS);
  assert.equal(formatHookOutput(parsed, benignDecision), null);
});

test("Claude Code asks the user, and gets all the other fields back unchanged", () => {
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

  const decision = evaluateCommand(parsed.command!, { ...WINDOWS, shell: "bash" });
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

test("Codex gets the new command with an approval, and the reason of a denial", () => {
  const pureStdin = {
    turn_id: "turn_123",
    tool_name: "Bash",
    tool_input: {
      command: "cd app && npm install express",
    },
  };
  const parsedPure = parseHookInput(pureStdin);
  assert.equal(parsedPure.harness, "codex");

  const pureDecision = evaluateCommand(parsedPure.command!, LINUX);
  const pureOut = formatHookOutput(parsedPure, pureDecision) as {
    hookSpecificOutput: {
      permissionDecision: string;
      updatedInput: Record<string, unknown>;
    };
  };
  assert.equal(pureOut.hookSpecificOutput.permissionDecision, "allow");
  assert.match(pureOut.hookSpecificOutput.updatedInput.command as string, /export PATH=/);

  const bypassDecision = evaluateCommand("\\npm install express", LINUX);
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

test("the PowerShell tool of Claude Code gets a PowerShell rewrite, its Bash tool one for bash", () => {
  const out = askGuard("npm install express", { tool: "PowerShell", computer: WINDOWS });
  assert.equal(out.decision, "ask");
  assert.match(
    out.command!,
    /^Remove-Item Function:\\npm .*\$env:PATH = "C:\\Users\\Pam\\\.safe-chain\\shims;/,
  );

  assert.match(askGuard("npm install express", { computer: WINDOWS }).command!, /posix-shims/);
  assert.equal(
    askGuard('& "C:\\Program Files\\nodejs\\npm.cmd" install x', { tool: "PowerShell", computer: WINDOWS })
      .decision,
    "deny",
  );

  // pwsh on Linux/macOS separates PATH entries with ":"
  assert.match(
    askGuard("npm install express", { tool: "PowerShell" }).command!,
    /shims:\/home\/pam\/\.safe-chain\/bin:"/,
  );
});

test("the rewritten command goes back in the field it came from", () => {
  const rewrite = {
    action: "rewrite",
    rewrittenCommand: "NEW",
    analysis: { isPurePackageCommand: true },
  } as unknown as PolicyDecision;
  const specific = (tool_input: object) =>
    (
      formatHookOutput(parseHookInput({ tool_name: "Bash", tool_input }, "claude"), rewrite) as {
        hookSpecificOutput: { updatedInput: object };
      }
    ).hookSpecificOutput.updatedInput;
  assert.deepEqual(specific({ command: "a", timeout: 5 }), { command: "NEW", timeout: 5 });
  assert.deepEqual(specific({ cmd: "a" }), { cmd: "NEW" });
  assert.deepEqual(specific({ command: "a", cmd: "b" }), { command: "NEW", cmd: "b" });

  const overwrite = (args: object) =>
    formatHookOutput(parseHookInput({ toolCall: { name: "run_command", args } }), rewrite)?.overwrite;
  assert.deepEqual(overwrite({ CommandLine: "a" }), { CommandLine: "NEW" });
  assert.deepEqual(overwrite({ command: "a" }), { command: "NEW" });
  assert.deepEqual(overwrite({ CommandLine: "a", command: "b" }), { CommandLine: "NEW" });

  // A rewrite without a command would run the original one
  const broken = { ...rewrite, rewrittenCommand: undefined } as unknown as PolicyDecision;
  assert.match(
    JSON.stringify(
      formatHookOutput(parseHookInput({ tool_name: "Bash", tool_input: { command: "a" } }, "claude"), broken),
    ),
    /"deny"/,
  );
});

test("a command that stands in two fields is rewritten in both", () => {
  const input = parseHookInput({ tool_name: "Bash", tool_input: { command: "npm i x", cmd: "npm i x" } });
  assert.deepEqual(input.commands, ["npm i x"]);
  const decision = evaluateCommand("npm i x", LINUX);
  const output = JSON.stringify(formatHookOutput(input, decision));
  assert.equal(output.match(/export PATH=/g)?.length, 2, output);
  assert.doesNotMatch(output, /"npm i x"/);
});
