import assert from "node:assert/strict";
import test from "node:test";
import { answerPayload } from "../../src/cli/hook.ts";
import { ALL_PACKAGE_MANAGERS } from "../../src/tools.ts";
import { withEnv } from "../support/folders.ts";

/** The answer to a payload, without starting the program. hook.slow.test.ts does the same with it. */

/** Without the variables that also choose a mode or a shell. */
const NO_GUARD_VARIABLES = { SAFE_CHAIN_GUARD_MODE: undefined, SAFE_CHAIN_GUARD_SHELL: undefined };

test("a hook answers each kind of tool call", () => {
  withEnv(NO_GUARD_VARIABLES, () => {
    const answer = (payload: object, ...args: string[]): string =>
      JSON.stringify(answerPayload(JSON.stringify(payload), args, "/opt/guard"));
    const run = (command: string): object => ({ tool_name: "Bash", tool_input: { command } });
    assert.equal(answer(run("ls")), "null");
    assert.match(answer(run("/usr/bin/npm install x")), /"permissionDecision":"deny"/);

    const edit = (file_path: string, command?: string): object => ({
      tool_name: "Odd",
      tool_input: { file_path, command },
    });
    assert.equal(answer(edit("a.ts")), "null");
    assert.match(answer(edit("/opt/guard/dist/cli.js")), /"deny".*Blocked write/);
    assert.match(answer(edit("/opt/guard/dist/cli.js", "ls")), /"deny".*Blocked write/);
    assert.equal(answer(edit("a.ts", "ls")), "null");
    assert.match(answer(edit("a.ts", "/usr/bin/npm install x")), /"deny"/);

    const patch = (command: string): object => ({ tool_name: "apply_patch", tool_input: { command } });
    assert.match(answer(patch("nonsense")), /"deny".*could not read any file path from this patch/);
    assert.equal(answer(patch("*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch")), "null");

    const batch = (...commands: string[]): string =>
      answer(
        {
          toolCall: {
            name: "mcp_agy-fast_fast_run_checks",
            args: { commands: commands.map((command) => ({ command })) },
          },
        },
        ...["--harness", "antigravity", "--shell", "bash"],
      );
    assert.equal(batch("ls", "git status"), "null");
    assert.match(batch("ls", "/usr/bin/npm install x"), /"decision":"deny".*Direct package manager path/);
    assert.match(batch("/usr/bin/npm install x"), /"decision":"deny"/);
  });
});

test("a payload that cannot be read is denied when it names any package manager", () => {
  const answer = (payload: string): string => JSON.stringify(answerPayload(payload, [], "/opt/guard"));
  for (const name of [...ALL_PACKAGE_MANAGERS, "pip312", "safe-chain", "NPM"]) {
    assert.match(answer(`{broken "${name} install x"`), /"deny".*malformed/, name);
  }
  for (const text of ["{broken", "{broken pipeline", "{broken npmrc"]) {
    assert.equal(answer(text), "null", text);
  }
});
