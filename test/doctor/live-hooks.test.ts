import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { launchHook, runDoctor } from "../../src/doctor.ts";
import { getConfigPath } from "../../src/installer.ts";
import type { DoctorReport, HarnessKind } from "../../src/types.ts";
import { AGENTS } from "../support/agents.ts";
import {
  type Answer,
  type ClaudeSettings,
  computer,
  DENY,
  detailOf,
  fixFor,
  HOOKS,
  HOOKS_FAILED,
  HOOKS_WORK,
  installGuard,
  NO_HOOKS,
  outcome,
  PLATFORMS,
  type Platform,
  printed,
  type StartedProgram,
  WINDOWS_POWERSHELL,
} from "../support/doctor.ts";
import { withTempFolder } from "../support/folders.ts";

/** Every installed hook is started with a call that it must deny. */

test("a hook only counts as working when it denies", () => {
  const answerWith = (decision: string): string =>
    JSON.stringify({ decision, hookSpecificOutput: { permissionDecision: decision } });
  const bad: Record<string, Answer> = {
    crashes: { status: 1, stdout: "" },
    "denies and crashes": { status: 1, stdout: answerWith("deny") },
    "does not start or takes too long": { status: null, stdout: null },
    "says nothing": printed(""),
    "writes something else": printed("Debugger attached: deny"),
    "writes empty JSON": printed("null"),
    "gives no decision": printed("{}"),
    allows: printed(answerWith("allow")),
  };
  const cases: [HarnessKind, string, string][] = [
    ["antigravity", "Antigravity", "Claude Code, Codex CLI"],
    ["claude", "Claude Code", "Antigravity, Codex CLI"],
    ["codex", "Codex CLI", "Antigravity, Claude Code"],
  ];
  const examineAll = (home: string, platform: Platform): void => {
    for (const [broken, label, others] of cases) {
      for (const [what, answer] of Object.entries(bad)) {
        const hook = (agent: HarnessKind): Answer => (agent === broken ? answer : printed(DENY[agent]));
        const report = runDoctor(home, platform, computer(home, { hook }));
        assert.equal(outcome(report, HOOKS), `${HOOKS_FAILED} ${label}`, `${broken} hook ${what}`);
        assert.equal(detailOf(report, HOOKS), `Working: ${others}`);
        assert.match(fixFor(report, HOOKS), /^Re-run 'safe-chain-guard install --all'/);
        assert.equal(report.healthy, false);
      }
    }
  };
  for (const platform of PLATFORMS) {
    withTempFolder((home) => {
      installGuard(home, platform);
      examineAll(home, platform);
    });
  }
});

test("each agent must answer in its own format", () => {
  withTempFolder((home) => {
    installGuard(home, "linux");
    const otherFormat = { antigravity: DENY.claude, claude: DENY.antigravity, codex: DENY.antigravity };
    const hook = (agent: HarnessKind): Answer => printed(otherFormat[agent]);
    const report = runDoctor(home, "linux", computer(home, { hook }));
    assert.equal(outcome(report, HOOKS), `${HOOKS_FAILED} Antigravity, Claude Code, Codex CLI`);
    assert.equal(detailOf(report, HOOKS), "none", "there are no working hooks to list");
  });
});

test("the Codex hook must deny both a direct npm and a patch of a protected file", () => {
  withTempFolder((home) => {
    installGuard(home, "linux", ["codex"]);
    const examine = (patchAnswer: Answer): DoctorReport => {
      const hook = (_: HarnessKind, payload: string): Answer =>
        payload.includes("apply_patch") ? patchAnswer : printed(DENY.codex);
      return runDoctor(home, "linux", computer(home, { hook }));
    };
    const working = examine(printed(DENY.codex));
    assert.equal(outcome(working, HOOKS), `${HOOKS_WORK} Codex CLI`);
    assert.match(detailOf(working, HOOKS), /approve both hooks with '\/hooks'/);

    for (const answer of [printed(""), printed("{}"), { status: 1, stdout: DENY.codex }]) {
      assert.equal(outcome(examine(answer), HOOKS), `${HOOKS_FAILED} Codex CLI`);
    }
  });
});

test("only the agents with a hook are examined", () => {
  withTempFolder((home) => {
    const examine = (): DoctorReport => runDoctor(home, "linux", computer(home));
    assert.equal(outcome(examine(), HOOKS), NO_HOOKS);
    assert.match(fixFor(examine(), HOOKS), /^Run 'safe-chain-guard install /);

    installGuard(home, "linux", ["claude"]);
    assert.equal(outcome(examine(), HOOKS), `${HOOKS_WORK} Claude Code`);
    assert.doesNotMatch(detailOf(examine(), HOOKS), /Codex/, "the note about Codex is for Codex users");
    installGuard(home, "linux", ["antigravity"]);
    assert.equal(outcome(examine(), HOOKS), `${HOOKS_WORK} Antigravity, Claude Code`);
  });
});

test("the report says what doctor cannot know about the hooks of each agent", () => {
  withTempFolder((home) => {
    const notes = (agent: HarnessKind): string => {
      installGuard(home, "linux", [agent]);
      return detailOf(runDoctor(home, "linux", computer(home)), HOOKS);
    };
    assert.equal(notes("antigravity"), "none");
    assert.match(notes("claude"), /^Claude Code: only .*settings\.json was checked.*"disableAllHooks"/);
    assert.match(notes("codex"), /Codex also needs your approval.*'\/hooks'/);
    assert.match(notes("codex"), /^Claude Code: only /, "one note does not replace the other");
  });
});

test("every installed command is started, not only the first", () => {
  withTempFolder((home) => {
    installGuard(home, "linux", ["claude"]);
    const file = getConfigPath("claude", home);
    const settings = JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeSettings;
    const command = '"/old/node" "/old/safe-chain-guard/dist/cli.js" hook --harness claude';
    settings.hooks.PreToolUse.push({ matcher: "Write", hooks: [{ type: "command", command }] });
    fs.writeFileSync(file, JSON.stringify(settings));

    const hook = (_: HarnessKind, _payload: string, commandLine: string): Answer =>
      commandLine === command ? { status: 1, stdout: "" } : printed(DENY.claude);
    const report = runDoctor(home, "linux", computer(home, { hook }));
    assert.equal(outcome(report, HOOKS), `${HOOKS_FAILED} Claude Code`);
  });
});

test("a hook receives the same tool call that its agent would send", () => {
  const directNpm = "/usr/bin/npm install safe-chain-test";
  const patch = "*** Begin Patch\n*** Add File: .npmrc\n+x\n*** End Patch";
  const toolCall = (tool_name: string, command: string): object => ({
    hook_event_name: "PreToolUse",
    tool_name,
    tool_input: { command },
  });
  const antigravityCall = {
    hookEventName: "PreToolUse",
    toolCall: { name: "run_command", args: { CommandLine: directNpm } },
  };
  withTempFolder((home) => {
    installGuard(home, "linux");
    const received: unknown[] = [];
    const hook = (agent: HarnessKind, payload: string): Answer => {
      received.push([agent, JSON.parse(payload)]);
      return printed(DENY[agent]);
    };
    runDoctor(home, "linux", computer(home, { hook }));
    assert.deepEqual(received, [
      ["antigravity", antigravityCall],
      ["claude", toolCall("Bash", directNpm)],
      ["codex", toolCall("Bash", directNpm)],
      ["codex", toolCall("apply_patch", patch)],
    ]);
  });
});

const WINDOWS_CMD = /^[A-Z]:\\.*\\System32\\cmd\.exe$/i;

test("each hook is started the way its agent starts it", () => {
  const command = '"/opt/node" "cli.js" hook --harness x';
  const start = (harness: HarnessKind, platform: Platform): StartedProgram => {
    const started: StartedProgram[] = [];
    const answer = launchHook(harness, command, "the payload", platform, (file, args, options) => {
      started.push({ file, args, options });
      return { status: 3, stdout: " the answer\r\n" };
    });
    assert.deepEqual(answer, { status: 3, stdout: "the answer" });
    assert.equal(started.length, 1);
    return started[0]!;
  };
  for (const platform of PLATFORMS) {
    for (const harness of AGENTS) {
      const { file, args, options } = start(harness, platform);
      assert.equal(options.input, "the payload");
      assert.ok(options.timeout! > 0, "a hook that hangs must not hang doctor");
      if (harness === "codex" && platform === "win32") {
        assert.match(file, WINDOWS_POWERSHELL);
        assert.deepEqual(args, ["-NoProfile", "-Command", command]);
        assert.equal(options.shell, undefined);
      } else {
        assert.deepEqual([file, args], [command, []]);
        assert.match(String(options.shell), platform === "win32" ? WINDOWS_CMD : /^\/bin\/sh$/);
      }
    }
  }
});
