import assert from "node:assert/strict";
import test from "node:test";
import { formatHookOutput, inferShellFlavor, parseHookInput } from "../src/harnesses.ts";
import { evaluateCommand } from "../src/policy.ts";
import type { PolicyDecision, SafeChainInstallInfo } from "../src/types.ts";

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

test("payload shapes: every field that can carry a command or a path is read", () => {
  const claude = (tool_input: unknown, extra: object = {}) =>
    parseHookInput({ tool_name: "Bash", tool_input, ...extra }, "claude");
  const agy = (args: unknown, extra: object = {}) =>
    parseHookInput({ toolCall: { name: "run_command", args }, ...extra });

  assert.deepEqual(claude({ cmd: "npm i x" }).commands, ["npm i x"]);
  assert.deepEqual(claude({ command: "a", cmd: "b" }).commands, ["a", "b"]);
  assert.deepEqual(claude({ cmd: 7 }).commands, []);
  assert.deepEqual(agy({ CommandLine: "a", command: "b" }).commands, ["a", "b"]);

  // Batch tools
  assert.deepEqual(
    agy({
      commands: ["npm i x", "  ", 7, null, { command: "npm i y" }, { command: " " }, { command: 7 }, {}],
    }).commands,
    ["npm i x", "npm i y"],
  );
  assert.deepEqual(agy({ commands: "npm i x" }).commands, []);

  // Other spellings of the same fields
  const camel = parseHookInput({ toolName: "Bash", toolInput: { command: "npm i x" } }, "claude");
  assert.deepEqual([camel.toolName, camel.commands], ["Bash", ["npm i x"]]);
  assert.equal(parseHookInput({ tool_input: {} }, "claude").toolName, "");
  assert.equal(parseHookInput({ tool_name: 7, toolName: 7 }, "claude").toolName, "");
  assert.equal(claude({}, { permission_mode: 7 }).permissionMode, undefined);
  assert.equal(claude({}, { permission_mode: "auto" }).permissionMode, "auto");

  // A patch sent as plain text
  const patch = parseHookInput(
    { tool_name: "apply_patch", tool_input: "*** Begin Patch\n*** Update File: .npmrc\n*** End Patch" },
    "codex",
  );
  assert.deepEqual([patch.commands, patch.filePaths], [[], [".npmrc"]]);

  // Nothing usable must not throw: the CLI would then fail closed on harmless calls
  for (const payload of [null, 7, "text", []]) {
    const empty = parseHookInput(payload);
    assert.deepEqual(
      [empty.harness, empty.toolName, empty.commands, empty.command, empty.filePaths],
      ["claude", "", [], null, []],
    );
    assert.equal(parseHookInput(payload, "codex").harness, "codex");
  }
  for (const toolCall of [undefined, 7, {}, { name: 7, args: 7 }]) {
    const empty = parseHookInput({ toolCall }, "antigravity");
    assert.deepEqual([empty.harness, empty.toolName, empty.commands], ["antigravity", "", []]);
  }

  // Working directory
  assert.equal(agy({ Cwd: " /a " }, { cwd: "/b" }).cwd, "/a");
  for (const Cwd of [undefined, " ", 7]) assert.equal(agy({ Cwd }, { cwd: "/b" }).cwd, "/b");
  assert.equal(claude({}, { cwd: " " }).cwd, undefined);

  // Who is calling, when the hook command does not say
  assert.equal(parseHookInput({ tool_name: "Bash", tool_input: {} }).harness, "claude");
  for (const mark of [{ turn_id: "t" }, { codex_session_id: "s" }, { source: "codex" }]) {
    assert.equal(parseHookInput({ tool_name: "Bash", tool_input: {}, ...mark }).harness, "codex");
  }
  assert.equal(parseHookInput({ source: "startup" }).harness, "claude");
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

test("every field that names a file is protected", () => {
  const files = (tool_input: unknown): string[] =>
    parseHookInput({ tool_name: "Edit", tool_input }, "claude").filePaths;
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
    assert.deepEqual(files({ [key]: " a.ts " }), ["a.ts"], key);
    assert.deepEqual(files({ [key]: " " }), [], key);
    assert.deepEqual(files({ [key]: 7 }), [], key);
  }
  for (const key of ["path", "file_path", "filePath", "TargetFile"]) {
    assert.deepEqual(
      files({ edits: [null, 7, { [key]: "a.ts" }, { [key]: " " }, { [key]: 7 }, { [key]: "b.ts" }] }),
      ["a.ts", "b.ts"],
      key,
    );
  }
  assert.deepEqual(files({ edits: "a.ts" }), []);
  assert.deepEqual(files({ path: "a.ts", file_path: "a.ts" }), ["a.ts"]);
  const patch =
    "*** Begin Patch\n*** Update File: a.ts\n*** Move to: b.ts\n*** Add File:  \n*** Delete File: c.ts\n*** End Patch";
  for (const key of ["patch", "input", "diff", "command"])
    assert.deepEqual(files({ [key]: patch }), ["a.ts", "b.ts", "c.ts"], key);
  assert.deepEqual(files({ input: "*** Update File: a.ts" }), ["a.ts"]);
  assert.deepEqual(files({ input: "a.ts", patch: 7 }), []);
  assert.deepEqual(files({ command: "echo '*** Move to: a.ts'" }), []);

  // A patch is a file edit, not a command, whatever the tool is called
  assert.deepEqual(
    parseHookInput({ tool_name: "apply_patch", tool_input: { command: "npm i x" } }, "codex").commands,
    [],
  );
  assert.deepEqual(
    parseHookInput({ tool_name: "Bash", tool_input: { command: patch } }, "codex").commands,
    [],
  );
  assert.deepEqual(
    parseHookInput({ tool_name: "Bash", tool_input: { command: "npm i x" } }, "codex").commands,
    ["npm i x"],
  );
});
