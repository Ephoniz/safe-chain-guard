import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { findUncoveredClaudeTools, runDoctor } from "../../src/doctor.ts";
import { getConfigPath } from "../../src/installer.ts";
import type { DoctorReport, HarnessKind } from "../../src/types.ts";
import { AGENTS } from "../support/agents.ts";
import {
  CLAUDE_SETTINGS,
  type ClaudeSettings,
  COVERAGE,
  computer,
  detailOf,
  fixFor,
  HOOKS,
  HOOKS_WORK,
  installGuard,
  NO_HOOKS,
  outcome,
} from "../support/doctor.ts";
import { installSafeChain, withTempFolder, writeFile } from "../support/folders.ts";

/** The settings files of the agents: is our hook in there, and is it turned on? */

test("settings that cannot be read are a failure, whatever the other agents do", () => {
  withTempFolder((home) => {
    const examine = (): DoctorReport => runDoctor(home, "linux", computer(home));
    installSafeChain(home, "linux");
    const file = getConfigPath("claude", home);
    for (const content of ["{ broken", "null", "[]", '"text"', "7"]) {
      writeFile(file, content);
      const alone = examine();
      assert.ok(outcome(alone, CLAUDE_SETTINGS).startsWith(`fail: Could not read ${file}: `), content);
      assert.match(detailOf(alone, CLAUDE_SETTINGS), /no hook in it runs/);
      assert.match(fixFor(alone, CLAUDE_SETTINGS), /^Correct the file/);
      assert.equal(alone.healthy, false);
      assert.equal(outcome(alone, HOOKS), "not reported", "doctor cannot say that no hook is installed");
    }

    installGuard(home, "linux", ["codex"]);
    const withCodex = examine();
    assert.equal(outcome(withCodex, HOOKS), `${HOOKS_WORK} Codex CLI`);
    assert.match(outcome(withCodex, CLAUDE_SETTINGS), /^fail: Could not read/);
    assert.equal(withCodex.healthy, false);
  });
});

test("hooks that are turned off in the settings do not count as working", () => {
  withTempFolder((home) => {
    installGuard(home, "linux", ["claude", "antigravity"]);
    installSafeChain(home, "linux");
    const change = (harness: HarnessKind, apply: (settings: Record<string, unknown>) => object): void => {
      const file = getConfigPath(harness, home);
      const settings = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
      fs.writeFileSync(file, JSON.stringify(apply(settings)));
    };
    const examine = (): DoctorReport => runDoctor(home, "linux", computer(home));

    change("claude", (settings) => ({ ...settings, disableAllHooks: true }));
    const claudeOff = examine();
    const file = getConfigPath("claude", home);
    assert.equal(
      outcome(claudeOff, CLAUDE_SETTINGS),
      `fail: Hooks are turned off by "disableAllHooks": true in ${file}`,
    );
    assert.match(detailOf(claudeOff, CLAUDE_SETTINGS), /Only this file was checked.*project.*managed/);
    assert.equal(outcome(claudeOff, HOOKS), `${HOOKS_WORK} Antigravity`);
    assert.equal(claudeOff.healthy, false);

    change("antigravity", (settings) => ({
      "safe-chain-guard": { ...(settings["safe-chain-guard"] as object), enabled: false },
    }));
    const allOff = examine();
    assert.match(
      outcome(allOff, "Antigravity settings"),
      /^fail: Hooks are turned off by "enabled": false in .*hooks\.json$/,
    );
    assert.equal(detailOf(allOff, "Antigravity settings"), "none", "the note is about Claude Code");
    assert.equal(outcome(allOff, HOOKS), "not reported");

    for (const disableAllHooks of [false, "true", 1, null]) {
      change("claude", (settings) => ({ ...settings, disableAllHooks }));
      assert.equal(outcome(examine(), CLAUDE_SETTINGS), "not reported", String(disableAllHooks));
      assert.equal(outcome(examine(), HOOKS), `${HOOKS_WORK} Claude Code`);
    }
  });
});

test("turning hooks off is no problem for an agent without the guard", () => {
  withTempFolder((home) => {
    writeFile(getConfigPath("claude", home), JSON.stringify({ disableAllHooks: true }));
    const report = runDoctor(home, "linux", computer(home));
    assert.equal(outcome(report, CLAUDE_SETTINGS), "not reported");
    assert.equal(outcome(report, HOOKS), NO_HOOKS);
    assert.deepEqual(findUncoveredClaudeTools(home), [], "there is no hook that could miss a tool");
  });
});

test("the settings of the agents are named in the report", () => {
  const names: [HarnessKind, string][] = [
    ["antigravity", "Antigravity settings"],
    ["claude", CLAUDE_SETTINGS],
    ["codex", "Codex CLI settings"],
  ];
  for (const [agent, name] of names) {
    withTempFolder((home) => {
      writeFile(getConfigPath(agent, home), "{ broken");
      const report = runDoctor(home, "linux", computer(home));
      assert.match(outcome(report, name), /^fail: Could not read/);
    });
  }
});

test("settings that are empty, or belong to someone else, have no hook of ours", () => {
  const command = '"/opt/node" "/opt/safe-chain-guard/dist/cli.js" hook --harness claude';
  const ours = [{ type: "command", command }];
  const theirs = [{ type: "command", command: "my-linter" }];
  const groups = (...PreToolUse: unknown[]): string => JSON.stringify({ hooks: { PreToolUse } });
  const antigravity = (entry: unknown): string => JSON.stringify({ "safe-chain-guard": entry });
  const withoutHook: Record<HarnessKind, string[]> = {
    claude: [
      "",
      "{}",
      '{"hooks":null}',
      '{"hooks":{"PreToolUse":{}}}',
      groups(),
      groups({}),
      groups({ hooks: ours[0] }),
      groups({ hooks: theirs }),
    ],
    codex: ["", groups({ matcher: "Bash", hooks: [...theirs, {}] })],
    antigravity: [
      "",
      "{}",
      antigravity(null),
      antigravity({}),
      antigravity({ PreToolUse: [] }),
      antigravity({ PreToolUse: [{}] }),
      antigravity({ PreToolUse: [{ hooks: [] }] }),
      antigravity({ PreToolUse: [{ hooks: [{ command: 5 }, { command: "" }] }] }),
    ],
  };
  for (const agent of AGENTS) {
    for (const content of withoutHook[agent]) {
      withTempFolder((home) => {
        writeFile(getConfigPath(agent, home), content);
        const report = runDoctor(home, "linux", computer(home));
        assert.equal(outcome(report, HOOKS), NO_HOOKS, `${agent}: ${content}`);
        assert.equal(outcome(report, COVERAGE), "not reported", `${agent}: ${content}`);
      });
    }
  }
});

test("our hook is found between the hooks of other programs", () => {
  withTempFolder((home) => {
    installGuard(home, "linux", ["claude"]);
    const file = getConfigPath("claude", home);
    const settings = JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeSettings;
    const theirs = { type: "command", command: "my-linter" };
    settings.hooks.PreToolUse[0]!.hooks.unshift(theirs);
    settings.hooks.PreToolUse.unshift({ hooks: [theirs] });
    fs.writeFileSync(file, JSON.stringify(settings));

    const machine = computer(home);
    assert.match(outcome(runDoctor(home, "linux", machine), HOOKS), /^pass/);
    const hooksStarted = machine.started.filter((program) => program.options.input !== undefined);
    assert.equal(hooksStarted.length, 1, "the hooks of other programs are not started");
  });
});

test("odd entries next to our hook do not hide it", () => {
  const oddGroups = [null, 7, "text", {}, { hooks: null }, { hooks: 7 }];
  const oddHooks = [null, 7, "text", {}, { command: null }];
  const groupsFor = (harness: HarnessKind): unknown[] => {
    const command = `"/opt/node" "/opt/safe-chain-guard/dist/cli.js" hook --harness ${harness}`;
    return [...oddGroups, { matcher: "*", hooks: [...oddHooks, { type: "command", command }] }];
  };
  withTempFolder((home) => {
    const claude = { hooks: { PreToolUse: groupsFor("claude") } };
    const antigravity = { "safe-chain-guard": { enabled: true, PreToolUse: groupsFor("antigravity") } };
    writeFile(getConfigPath("claude", home), JSON.stringify(claude));
    writeFile(getConfigPath("antigravity", home), JSON.stringify(antigravity));
    const report = runDoctor(home, "linux", computer(home));
    assert.equal(outcome(report, HOOKS), `${HOOKS_WORK} Antigravity, Claude Code`);
  });
});
