import assert from "node:assert/strict";
import test from "node:test";
import { parseHookInput } from "../../src/harnesses.ts";

/** What the agents send: every field that can carry a command or a file is read. */

test("every field that can carry a command, a path or a mode is read", () => {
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
  assert.deepEqual(agy({ commands: "npm i x" }).commands, ["npm i x"]);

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

test("every field that names a file is read", () => {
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

  // Only the patch tool takes a patch: a shell runs its text, whatever it starts with
  assert.deepEqual(
    parseHookInput({ tool_name: "apply_patch", tool_input: { command: "npm i x" } }, "codex").commands,
    [],
  );
  assert.deepEqual(parseHookInput({ tool_name: "Bash", tool_input: { command: patch } }, "codex").commands, [
    patch,
  ]);
  assert.deepEqual(
    parseHookInput({ tool_name: "Bash", tool_input: { command: "npm i x" } }, "codex").commands,
    ["npm i x"],
  );
});

test("the files of a patch are read, wherever the patch is and whatever stands next to it", () => {
  const patch = (body: string): string => `*** Begin Patch\n${body}\n*** End Patch`;
  const codex = parseHookInput({
    turn_id: "t",
    tool_name: "apply_patch",
    tool_input: { command: patch("*** Add File: .npmrc\n+registry=x") },
  });
  assert.deepEqual([codex.commands, codex.filePaths], [[], [".npmrc"]]);
  const moved = parseHookInput(
    {
      tool_name: "apply_patch",
      tool_input: { command: patch("*** Update File: notes.txt\n*** Move to: .npmrc\n@@\n+x") },
    },
    "codex",
  );
  assert.deepEqual(moved.filePaths, ["notes.txt", ".npmrc"]);
  const viaShell = parseHookInput(
    {
      tool_name: "Bash",
      tool_input: { command: `apply_patch <<'EOF'\n${patch("*** Add File: .npmrc\n+x")}\nEOF` },
    },
    "codex",
  );
  assert.deepEqual(viaShell.filePaths, [".npmrc"]);
  assert.equal(viaShell.commands.length, 1);

  const decoy = parseHookInput({
    toolCall: { name: "write_file", args: { TargetFile: "~/.safe-chain/shims/npm", command: "true" } },
  });
  assert.deepEqual(decoy.filePaths, ["~/.safe-chain/shims/npm"]);
});
