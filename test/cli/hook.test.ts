import assert from "node:assert/strict";
import test from "node:test";
import { answerPayload } from "../../src/cli/hook.ts";
import { ALL_PACKAGE_MANAGERS } from "../../src/tools.ts";
import { addGitBashShims, installSafeChain, withEnv, withTempFolder } from "../support/folders.ts";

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

test("an install in a batch is denied for every agent, because the hook cannot rewrite one of many", () => {
  withTempFolder((home) => {
    installSafeChain(home, process.platform);
    addGitBashShims(home);
    withEnv({ ...NO_GUARD_VARIABLES, HOME: home, USERPROFILE: home }, () => {
      const answer = (payload: object, agent: string): string =>
        JSON.stringify(answerPayload(JSON.stringify(payload), ["--harness", agent], "/opt/guard"));
      for (const agent of ["claude", "codex"]) {
        const run = (tool_input: object): string => answer({ tool_name: "Bash", tool_input }, agent);
        assert.doesNotMatch(run({ command: "npm install x" }), /"deny"/, agent);
        for (const commands of [["npm install x"], "npm install x", [{ command: "npm install x" }]])
          assert.match(run({ commands }), /"deny".*inside batch/, agent);
        assert.equal(run({ commands: ["npm test"] }), "null", agent);
      }
    });
  });
});

test("a command that is no text is denied with a reason that says so", () => {
  const payload = JSON.stringify({ tool_name: "Bash", tool_input: { command: ["npm", "i"] } });
  assert.match(JSON.stringify(answerPayload(payload, [], "/opt/guard")), /"deny".*command.*is not text/);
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
