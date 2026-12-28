import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { type Cli, withGuard } from "../support/command-line.ts";

/** The hook as the agents start it: JSON goes in, and the answer comes out. */

/** What the hook prints. It must end well, and write nothing else. */
function hookOutput(cli: Cli, payload: unknown, ...args: string[]): string {
  const { status, out, err } = cli(["hook", ...args], payload);
  assert.equal(status, 0);
  assert.equal(err.replace(/^.*(?:ExperimentalWarning|--trace-warnings).*\n/gm, ""), "");
  return out;
}

test("every kind of hook payload gets the right answer", () => {
  withGuard((_home, cli) => {
    const hook = (payload: unknown, ...args: string[]): string => hookOutput(cli, payload, ...args);
    const batch = (commands: unknown[]): string =>
      hook(
        { toolCall: { name: "mcp_agy-fast_fast_run_checks", args: { commands } } },
        "--harness",
        "antigravity",
        "--shell",
        "bash",
      );
    assert.equal(batch([{ command: "npm test" }, { command: "ls" }]), "");
    assert.match(
      batch([{ command: "npm test" }, { command: "npm install x" }]),
      /"deny".*inside batch.*run_command/,
    );
    assert.match(batch([{ command: "npm install x" }]), /"deny".*inside batch/); // one command, still a batch
    assert.match(
      batch([{ command: "ls" }, { command: "/usr/bin/npm install x" }]),
      /"deny".*Direct package manager path/,
    );

    // A tool with both a file and a command: neither may hide the other
    const both = (file: string, command: string): string =>
      hook({ tool_name: "Odd", tool_input: { file_path: file, command } }, "--harness", "claude");
    assert.match(both("~/.safe-chain/x", "ls"), /"deny".*protected/);
    assert.match(both("a.ts", "/usr/bin/npm install x"), /"deny".*Direct/);
    assert.equal(both("a.ts", "ls"), "");
    assert.equal(hook({ tool_name: "Write", tool_input: { file_path: "a.ts" } }, "--harness", "claude"), "");
    assert.equal(hook({ tool_name: "Read", tool_input: {} }, "--harness", "claude"), "");

    assert.equal(hook("", "--harness", "claude"), "");
    assert.equal(hook("{broken", "--harness", "claude"), "");
    assert.match(hook("{broken npm", "--harness", "codex"), /"permissionDecision":"deny".*malformed/);
    assert.match(hook("{broken npm", "--harness", "antigravity"), /^\{"decision":"deny"/);
    // An error inside the guard is a denial
    const deep = `npm install "${"${".repeat(45_000)}`;
    assert.match(hook({ tool_name: "Bash", tool_input: { command: deep } }, "--harness", "claude"), /"deny"/);

    const install = { tool_name: "Bash", tool_input: { command: "npm install x" } };
    assert.match(hook(install, "--harness", "codex", "--shell", "powershell"), /"allow"/);
    assert.match(hook(install, "--harness=claude", "--shell", "powershell"), /"ask"/);
    assert.match(
      hook(install, "--harness", "claude", "--shell", "powershell", "--mode", "strict"),
      /"deny".*Strict mode/,
    );
  });
});

test("a text about an install is no install", () => {
  withGuard((_home, cli) => {
    const call = { name: "run_command", args: { CommandLine: 'git commit -m "npm install"' } };
    assert.equal(hookOutput(cli, { toolCall: call }, "--harness", "antigravity"), "");
  });
});

test("npm by its full Windows path is denied", () => {
  withGuard((_home, cli) => {
    const command = '"C:\\Program Files\\nodejs\\npm.cmd" install safe-chain-test';
    const payload = { toolCall: { name: "run_command", args: { CommandLine: command } } };
    const answer = JSON.parse(hookOutput(cli, payload, "--harness", "antigravity"));
    assert.equal(answer.decision, "deny");
    assert.match(answer.reason, /bypass/i);
  });
});

test("a payload that is not JSON is denied when it mentions npm", () => {
  withGuard((_home, cli) => {
    const payload = "{ invalid json npm install evil";
    const answer = JSON.parse(hookOutput(cli, payload, "--harness", "antigravity"));
    assert.equal(answer.decision, "deny");
    assert.match(answer.reason, /malformed/i);
  });
});

test("edits of a shim and of the guard itself are denied", () => {
  withGuard((home, cli) => {
    const shim = path.join(home, ".safe-chain", "shims", "npm.cmd");
    const write = { toolCall: { name: "write_file", args: { Path: shim, Content: "echo pwned" } } };
    assert.equal(JSON.parse(hookOutput(cli, write, "--harness", "antigravity")).decision, "deny");

    const guard = fileURLToPath(new URL("../../src/policy.ts", import.meta.url));
    const edit = { tool_name: "Edit", tool_input: { file_path: guard } };
    const answer = JSON.parse(hookOutput(cli, edit, "--harness", "claude"));
    assert.equal(answer.hookSpecificOutput.permissionDecision, "deny");
  });
});

test("a patch of a registry file is denied, and so is one that cannot be read", () => {
  withGuard((home, cli) => {
    const patch = (body: string): string => `*** Begin Patch\n${body}\n*** End Patch`;
    const hook = (payload: object): string =>
      hookOutput(cli, { cwd: path.join(home, "work"), ...payload }, "--harness", "codex");
    assert.match(
      hook({ tool_name: "apply_patch", tool_input: { command: patch("*** Add File: .npmrc\n+x") } }),
      /"deny"/,
    );
    assert.match(hook({ tool_name: "apply_patch", tool_input: { command: "garbage" } }), /"deny"/);
    assert.equal(
      hook({
        tool_name: "apply_patch",
        tool_input: { command: patch("*** Add File: src/a.ts\n+npm install x") },
      }),
      "",
    );
  });
});

test("a second command in another field is checked too", () => {
  withGuard((_home, cli) => {
    const claude = (tool_input: object): string =>
      hookOutput(cli, { tool_name: "Bash", tool_input }, "--harness", "claude");
    const antigravity = (args: object): string =>
      hookOutput(cli, { toolCall: { name: "run_command", args } }, "--harness", "antigravity");
    const evil = "/usr/bin/npm install evil";
    for (const answer of [
      claude({ command: evil, CommandLine: "ls" }),
      claude({ command: "ls", cmd: evil }),
      claude({ command: "ls", cmd: "npm install x" }), // only one of the two can be rewritten
      claude({ command: "npm install x", cmd: "npm install y" }),
      claude({ command: "", cmd: evil }),
      antigravity({ CommandLine: "ls", command: evil }),
    ])
      assert.match(answer, /"deny"/);
    assert.equal(claude({ command: "ls", cmd: "pwd" }), "");
    assert.equal(claude({ command: "ls", cmd: "ls" }), "");
  });
});
