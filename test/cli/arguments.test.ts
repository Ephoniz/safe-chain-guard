import assert from "node:assert/strict";
import test from "node:test";
import {
  flagValue,
  parseHarness,
  parseMode,
  parseShell,
  parseTargets,
  positionalArguments,
  UsageError,
} from "../../src/cli/arguments.ts";
import { AGENTS } from "../support/agents.ts";
import { withEnv } from "../support/folders.ts";

/** The words after `safe-chain-guard`. */

test("a flag has its value after a space or an equals sign", () => {
  const cases: [string, string | undefined][] = [
    ["--mode safe", "safe"],
    ["--mode=safe", "safe"],
    ["--dry-run --mode safe --json", "safe"],
    ["--mode= --x", ""],
    ["--mode", undefined],
    ["--mode --json", undefined],
    ["--mode --mode=safe", "safe"],
    ["--modes safe", undefined],
    ["npm install x", undefined],
    ["", undefined],
  ];
  for (const [line, value] of cases) assert.equal(flagValue(line.split(" "), "--mode"), value, line);
});

/** Without the variables that also choose a mode or a shell. */
const NO_GUARD_VARIABLES = { SAFE_CHAIN_GUARD_MODE: undefined, SAFE_CHAIN_GUARD_SHELL: undefined };

test("modes, agents and shells are read from the flags, or else from the variables", () => {
  withEnv(NO_GUARD_VARIABLES, () => {
    const modes = { "": "hybrid", safe: "safe", STRICT: "strict", hybrid: "hybrid", strcit: "safe" };
    for (const [name, mode] of Object.entries(modes)) assert.equal(parseMode([`--mode=${name}`]), mode, name);
    process.env.SAFE_CHAIN_GUARD_MODE = "Strict";
    assert.equal(parseMode([]), "strict");
    assert.equal(parseMode(["--mode", "safe"]), "safe", "the flag comes before the variable");

    for (const agent of [...AGENTS, "Claude"]) {
      assert.equal(parseHarness(["--harness", agent]), agent.toLowerCase());
    }
    assert.equal(parseHarness(["--harness", "other"]), undefined);
    assert.equal(parseHarness([]), undefined);

    const shells = { powershell: "powershell", PWSH: "powershell", bash: "bash", sh: "bash", posix: "bash" };
    for (const [name, shell] of Object.entries(shells)) assert.equal(parseShell(["--shell", name]), shell);
    assert.equal(parseShell(["--shell", "fish"]), undefined);
    assert.equal(parseShell([]), undefined);
    process.env.SAFE_CHAIN_GUARD_SHELL = "pwsh";
    assert.equal(parseShell([]), "powershell");
  });
});

test("the agents to install for, and the command to check, are what is left", () => {
  assert.deepEqual(parseTargets(["--all"]), AGENTS);
  assert.deepEqual(parseTargets(["--codex", "--dry-run", "--antigravity"]), ["antigravity", "codex"]);
  assert.throws(() => parseTargets(["--dry-run"]), UsageError);

  const words = "--mode safe npm install -g x --harness claude --verbose --shell bash y".split(" ");
  assert.deepEqual(positionalArguments(words), ["npm", "install", "-g", "x", "y"]);
  assert.deepEqual(positionalArguments(["ls", "--mode"]), ["ls"]);
});
