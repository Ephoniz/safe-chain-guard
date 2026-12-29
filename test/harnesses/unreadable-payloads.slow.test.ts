import assert from "node:assert/strict";
import test from "node:test";
import { parseHookInput } from "../../src/harnesses.ts";
import { withGuard } from "../support/command-line.ts";

/** Tool calls in an unusual form. The guard reads the command, or stops the call: it never stays silent. */

/** What the real hook answers next to a working Safe Chain, so that a plain install is no `deny`. */
function answer(payload: object, harness: string): string {
  let decision = "pass";
  withGuard((_home, cli) => {
    const { out } = cli(["hook", "--harness", harness], payload);
    decision = /"(?:permissionDecision|decision)":"(\w+)"/.exec(out)?.[1] ?? decision;
  });
  return decision;
}

test("a shell command that starts like a patch is still a command", () => {
  const command = "*** Begin Patch\nnpm install evil";
  for (const tool_name of ["Bash", "PowerShell"]) {
    assert.deepEqual(parseHookInput({ tool_name, tool_input: { command } }, "codex").commands, [command]);
  }
  assert.equal(answer({ tool_name: "Bash", tool_input: { command } }, "codex"), "deny");
  assert.deepEqual(
    parseHookInput({ tool_name: "apply_patch", tool_input: { command } }, "codex").commands,
    [],
  );
});

test("an input that is only text is a command, except for the patch tool", () => {
  const commandsOf = (tool_name: string, tool_input: string): string[] =>
    parseHookInput({ tool_name, tool_input }, "codex").commands;
  assert.deepEqual(commandsOf("Bash", "npm install evil"), ["npm install evil"]);
  assert.deepEqual(commandsOf("apply_patch", "npm install evil"), []);
});

test("a command that is not text is denied", () => {
  const command = ["bash", "-lc", "npm install evil"];
  assert.equal(answer({ tool_name: "Bash", tool_input: { command } }, "codex"), "deny");
  assert.equal(answer({ tool_name: "Bash", tool_input: { command: { cmd: "ls" } } }, "claude"), "deny");
  assert.equal(
    answer({ toolCall: { name: "run_command", args: { CommandLine: command } } }, "antigravity"),
    "deny",
  );
  for (const commands of [[command], [{ command }]]) {
    assert.equal(answer({ toolCall: { name: "run_checks", args: { commands } } }, "antigravity"), "deny");
  }
  assert.equal(answer({ tool_name: "Bash", tool_input: { command: "npm test" } }, "codex"), "pass");
  assert.equal(answer({ tool_name: "Bash", tool_input: { command: "npm i x" } }, "codex"), "allow");
  assert.equal(
    answer({ tool_name: "Read", tool_input: { file_path: "a.ts", command: null } }, "claude"),
    "pass",
  );
});

test("a batch that is one text cannot be rewritten either", () => {
  const run = (commands: string): string =>
    answer({ toolCall: { name: "run_checks", args: { commands } } }, "antigravity");
  assert.equal(run("npm install evil"), "deny");
  assert.equal(run("npm test"), "pass");
});

test("every name for a command is read in a batch too", () => {
  const args = { commands: [{ cmd: "npm i a" }, { CommandLine: "npm i b" }] };
  const { commands } = parseHookInput({ toolCall: { name: "run_checks", args } });
  assert.deepEqual(commands, ["npm i a", "npm i b"]);
});
