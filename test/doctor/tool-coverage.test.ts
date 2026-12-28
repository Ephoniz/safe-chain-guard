import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { readAgentHooks } from "../../src/doctor/hook-settings.ts";
import { covers } from "../../src/doctor/matchers.ts";
import { checkToolCoverage } from "../../src/doctor/tool-coverage.ts";
import { runDoctor } from "../../src/doctor.ts";
import { getConfigPath, installHooks } from "../../src/installer.ts";
import type { DoctorCheckResult, DoctorReport, HarnessKind } from "../../src/types.ts";
import { AGENTS } from "../support/agents.ts";
import {
  type ClaudeSettings,
  COVERAGE,
  computer,
  detailOf,
  fixFor,
  type HookGroup,
  installGuard,
  outcome,
} from "../support/doctor.ts";
import { installSafeChain, withTempFolder } from "../support/folders.ts";

/** The hook must run for every tool of an agent that installs packages or changes files. */

test("a matcher is read the way its agent reads it", () => {
  // [matcher, a tool, does the hook run for that tool?]
  const cases: Record<HarnessKind, [unknown, string, ReturnType<typeof covers>][]> = {
    claude: [
      [undefined, "Bash", "yes"],
      ["", "Bash", "yes"],
      ["*", "Bash", "yes"],
      ["Bash", "Bash", "yes"],
      ["Bash", "BashOutput", "no"],
      ["Edit|Write", "Write", "yes"],
      ["Edit, Bash , Write", "Bash", "yes"],
      ["Edit | Bash", "Bash", "yes"],
      ["Bas", "Bash", "no"], // only letters: an exact name
      ["Bas.", "Bash", "yes"], // anything else: a regular expression, not anchored
      ["Note.*", "NotebookEdit", "yes"],
      ["^Edit$", "NotebookEdit", "no"],
      ["bash", "Bash", "no"],
      ["(?i)bash", "Bash", "no"], // Claude Code uses JavaScript, where this is an error
      [null, "Bash", "no"],
      [7, "Bash", "no"],
    ],
    codex: [
      [undefined, "Bash", "yes"],
      ["", "apply_patch", "yes"],
      ["*", "apply_patch", "yes"],
      ["Bash|apply_patch", "apply_patch", "yes"],
      ["Bas", "Bash", "no"],
      ["^(Bash|apply)", "apply_patch", "yes"],
      ["Bash, apply_patch", "Bash", "no"], // a comma does not separate names here
      ["(?i)bash", "Bash", "unknown"], // an error in JavaScript, but not in Rust
    ],
    antigravity: [
      [undefined, "run_command", "yes"],
      ["*", "run_command", "yes"],
      ["run_command|write_file", "write_file", "yes"],
      ["run", "run_command", "yes"], // not documented: maybe exact, maybe not
      ["write_file", "run_command", "no"],
      ["(?i)RUN_COMMAND", "run_command", "unknown"],
    ],
  };
  for (const agent of AGENTS) {
    for (const [matcher, tool, expected] of cases[agent]) {
      assert.equal(
        covers(agent, matcher, tool),
        expected,
        `${agent}: ${JSON.stringify(matcher)} and ${tool}`,
      );
    }
  }
});

/** Changes the matchers of the installed hooks: the first group is for commands, the second for files. */
function setMatchers(home: string, agent: HarnessKind, change: (matchers: unknown[]) => unknown[]): void {
  const file = getConfigPath(agent, home);
  const settings = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, { PreToolUse: HookGroup[] }>;
  const entry = settings[agent === "antigravity" ? "safe-chain-guard" : "hooks"]!;
  const [hooks] = entry.PreToolUse.map((group) => group.hooks);
  const matchers = change(entry.PreToolUse.map((group) => group.matcher));
  entry.PreToolUse = matchers.map((matcher) => ({ matcher, hooks: hooks! }));
  fs.writeFileSync(file, JSON.stringify(settings));
}

test("the hook must run for every tool that installs packages or changes files", () => {
  const editTools = "Write, Edit, MultiEdit, NotebookEdit";
  const cases: [HarnessKind, (matchers: unknown[]) => unknown[], Record<string, string>][] = [
    ["claude", ([shell]) => [shell], { "Claude Code file tool coverage": editTools }],
    ["claude", ([, files]) => [files], { [COVERAGE]: "Bash, PowerShell, Monitor" }],
    [
      "claude",
      ([shell]) => [shell, "Edit|Write"],
      { "Claude Code file tool coverage": "MultiEdit, NotebookEdit" },
    ],
    [
      "codex",
      () => ["Read", "Read"],
      { "Codex CLI shell tool coverage": "Bash", "Codex CLI file tool coverage": "apply_patch" },
    ],
    [
      "antigravity",
      ([, files]) => [files],
      { "Antigravity shell tool coverage": "run_command, mcp_agy-fast_fast_run_checks" },
    ],
    ["claude", () => ["*"], {}],
    ["codex", () => [""], {}],
    ["antigravity", () => [undefined], {}],
    ["claude", ([shell, files]) => [files, "Read", shell], {}],
  ];
  for (const [agent, change, expected] of cases) {
    withTempFolder((home) => {
      installSafeChain(home, "linux");
      installGuard(home, "linux", [agent]);
      const examine = (): DoctorReport => runDoctor(home, "linux", computer(home));
      const problems = (report: DoctorReport): DoctorCheckResult[] =>
        report.checks.filter((check) => check.name.endsWith("coverage"));
      assert.deepEqual(problems(examine()), [], `${agent} as installed`);

      setMatchers(home, agent, change);
      const found = problems(examine()).map((check) => [check.name, `${check.status}: ${check.summary}`]);
      const failures = Object.entries(expected).map(([name, tools]) => [
        name,
        `fail: Hook does not run for: ${tools}`,
      ]);
      assert.deepEqual(found, failures, agent);
      assert.equal(examine().healthy, failures.length === 0);
      for (const check of problems(examine())) {
        assert.equal(
          check.remediation,
          `Re-run 'safe-chain-guard install --${agent}' to update the hook matcher.`,
        );
      }
    });
  }
});

test("a matcher that doctor cannot read is a warning, not a guess", () => {
  withTempFolder((home) => {
    installSafeChain(home, "linux");
    installGuard(home, "linux", ["codex"]);
    setMatchers(home, "codex", ([, files]) => ["(?i)bash", files]);
    const report = runDoctor(home, "linux", computer(home));
    const name = "Codex CLI shell tool coverage";
    assert.equal(outcome(report, name), "warn: Cannot tell whether the hook runs for: Bash");
    assert.match(detailOf(report, name), /matcher.*\(\?i\)bash/);
    assert.equal(report.healthy, true);
  });
});

test("the matcher of the Claude Code hook must cover every shell tool", () => {
  withTempFolder((home) => {
    installGuard(home, "linux", ["claude"]);
    const file = getConfigPath("claude", home);
    const installed = fs.readFileSync(file, "utf8");
    const examine = (shellMatcher: string): DoctorReport => {
      fs.writeFileSync(file, installed.replace("Bash|PowerShell|Monitor", shellMatcher));
      return runDoctor(home, "linux", computer(home));
    };
    assert.equal(outcome(examine("Bash|PowerShell|Monitor"), COVERAGE), "not reported");
    assert.equal(outcome(examine("Bash | PowerShell | Monitor"), COVERAGE), "not reported");
    assert.equal(outcome(examine(".*"), COVERAGE), "not reported");

    const old = examine("Bash"); // what version 0.1.0 installed
    assert.equal(outcome(old, COVERAGE), "fail: Hook does not run for: PowerShell, Monitor");
    assert.match(fixFor(old, COVERAGE), /install --claude/);
    assert.match(detailOf(old, COVERAGE), /skip safe-chain-guard/);
    assert.equal(old.healthy, false);
  });
});

const coverageOf = (home: string): string[] =>
  checkToolCoverage(readAgentHooks("claude", home)).map(({ summary }) => summary);

test("the matcher of another program does not cover our hook", () => {
  withTempFolder((home) => {
    installGuard(home, "linux", ["claude"]);
    const file = getConfigPath("claude", home);
    const settings = JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeSettings;
    settings.hooks.PreToolUse[0]!.matcher = "Bash";
    const theirs = { matcher: "PowerShell|Monitor", hooks: [{ command: "my-linter" }, null] };
    const PreToolUse = [...settings.hooks.PreToolUse, theirs, null, { matcher: "Monitor" }];
    fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse } }));
    assert.deepEqual(coverageOf(home), ["Hook does not run for: PowerShell, Monitor"]);
  });
});

test("installing again repairs a matcher that misses a tool", () => {
  withTempFolder((home) => {
    const file = path.join(home, ".claude", "settings.json");
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    installHooks({ targets: ["claude"], cliPath, homeDir: home });
    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    const [shellGroup] = config.hooks.PreToolUse;
    assert.deepEqual(coverageOf(home), []);

    shellGroup.matcher = "Bash";
    fs.writeFileSync(file, JSON.stringify(config));
    assert.deepEqual(coverageOf(home), ["Hook does not run for: PowerShell, Monitor"]);

    installHooks({ targets: ["claude"], cliPath, homeDir: home });
    assert.deepEqual(coverageOf(home), []);
  });
});
