import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath } from "../../src/installer.ts";
import type { HarnessKind } from "../../src/types.ts";
import { AGENTS } from "../support/agents.ts";
import { withGuard } from "../support/command-line.ts";

/** The commands that a user types: `install`, `uninstall`, `check`, `doctor` and `help`. */

const existing = (home: string): HarnessKind[] => AGENTS.filter((a) => fs.existsSync(getConfigPath(a, home)));

test("install and uninstall touch only the agents asked for", () => {
  withGuard((home, cli) => {
    for (const command of ["install", "uninstall"]) {
      const none = cli([command]);
      assert.equal(none.status, 1);
      assert.match(none.err, /at least one target/);
    }
    assert.equal(cli(["install", "--all", "--dry-run"]).status, 0);
    assert.deepEqual(existing(home), []);
    for (const agent of AGENTS) {
      const res = cli(["install", `--${agent}`]);
      assert.equal(res.status, 0);
      assert.match(res.out, /Installed /);
      assert.deepEqual(existing(home), [agent]);
      assert.match(cli(["uninstall", `--${agent}`]).out, /Removed /);
      assert.doesNotMatch(fs.readFileSync(getConfigPath(agent, home), "utf8"), /cli\.ts/);
      fs.rmSync(getConfigPath(agent, home));
      fs.rmSync(`${getConfigPath(agent, home)}.bak`);
    }
    cli(["install", "--all"]);
    assert.deepEqual(existing(home), AGENTS);
    const bad = cli(["install", "--claude", "--mode", "saef"]);
    assert.match(bad.err, /Unknown --mode/);
  });
});

test("safe mode is installed by flag, survives a reinstall and reaches the hook", () => {
  withGuard((home, cli) => {
    const settings = path.join(home, ".claude", "settings.json");

    assert.equal(cli(["install", "--claude", "--mode", "saef"]).status, 1);
    assert.equal(cli(["install", "--claude", "--mode"]).status, 1);
    assert.equal(fs.existsSync(settings), false);

    assert.equal(cli(["install", "--claude", "--mode", "safe"]).status, 0);
    assert.equal(cli(["install", "--claude"]).status, 0); // not a terminal: must not wait for an answer
    assert.match(fs.readFileSync(settings, "utf8"), / --mode safe"/);
    assert.equal(cli(["install", "--claude", "--mode", "hybrid"]).status, 0);
    assert.doesNotMatch(fs.readFileSync(settings, "utf8"), /--mode/);

    const payload = {
      tool_name: "PowerShell",
      permission_mode: "bypassPermissions",
      tool_input: { command: "npx cowsay" },
    };
    assert.match(cli(["hook", "--harness", "claude", "--mode", "safe"], payload).out, /"ask"/);
    assert.match(cli(["hook", "--harness", "claude"], payload).out, /"allow"/);
  });
});

test("check with an agent reports what that agent is told", () => {
  withGuard((_home, cli) => {
    const check = (...args: string[]): unknown[] => {
      const { status, out } = cli(["check", "--shell", "bash", ...args]);
      const { action, permission, rewrittenCommand } = JSON.parse(out) as Record<string, unknown>;
      return [status, action, permission, rewrittenCommand === null];
    };
    assert.deepEqual(check("npm install x", "--harness", "claude"), [0, "rewrite", "ask", false]);
    assert.deepEqual(check("npm install x", "--harness", "codex"), [0, "rewrite", "allow", false]);
    // Codex hooks cannot ask, and do not see what is typed into a shell
    assert.deepEqual(check("npx x", "--harness", "codex", "--mode", "safe"), [2, "deny", null, true]);
    assert.deepEqual(check("bash", "--harness", "codex"), [2, "deny", null, true]);
    assert.deepEqual(check("bash", "--harness", "claude"), [0, "allow", null, true]);
  });
});

test("check reports the decision and exits with 2 on a denial", () => {
  withGuard((_home, cli) => {
    const check = (...args: string[]): { status: number | null; json: Record<string, unknown> } => {
      const res = cli(["check", ...args]);
      return { status: res.status, json: JSON.parse(res.out) as Record<string, unknown> };
    };
    const ok = check("npm", "install", "x", "--shell", "powershell", "--harness", "claude", "--mode", "safe");
    assert.deepEqual(
      [ok.status, ok.json.command, ok.json.action, ok.json.mode, ok.json.shell],
      [0, "npm install x", "rewrite", "safe", "powershell"],
    );
    const denied = check("/usr/bin/npm install x");
    assert.deepEqual([denied.status, denied.json.action, denied.json.mode], [2, "deny", "hybrid"]);
    assert.equal(check("--shell=powershell", "ls").json.shell, "powershell");

    for (const [name, shell] of [
      ["pwsh", "powershell"],
      ["powershell", "powershell"],
      ["bash", "bash"],
      ["sh", "bash"],
      ["posix", "bash"],
    ]) {
      assert.equal(check("ls", "--shell", name!).json.shell, shell);
    }
    const byDefault = process.platform === "win32" ? "powershell" : "bash";
    assert.equal(check("ls", "--shell", "fish").json.shell, byDefault);
    // Only Claude Code uses Bash on Windows, so this also shows that --harness is read
    assert.equal(check("ls", "--harness", "claude").json.shell, "bash");
    assert.equal(check("ls", "--harness", "codex").json.shell, byDefault);

    const nothing = cli(["check"]);
    assert.equal(nothing.status, 1);
    assert.match(nothing.err, /provide a command/);
  });
});

test("check exits with 2 for npm by its full path", () => {
  withGuard((_home, cli) => {
    const { status, out } = cli(["check", "/usr/bin/npm install express"]);
    assert.equal(status, 2);
    assert.equal(JSON.parse(out).action, "deny");
  });
});

test("help, unknown commands and doctor end with the right exit code", () => {
  withGuard((_home, cli) => {
    for (const args of [[], ["-h"], ["--help"], ["help"]]) {
      const res = cli(args);
      assert.equal(res.status, 0);
      assert.match(res.out, /^safe-chain-guard .*[\s\S]*Usage:/);
    }
    const unknown = cli(["instal"]);
    assert.equal(unknown.status, 1);
    assert.match(unknown.err, /Unknown subcommand: 'instal'/);
    assert.match(unknown.out, /Usage:/);

    const report = cli(["doctor", "--json"]);
    const parsed = JSON.parse(report.out) as { healthy: boolean; checks: unknown[] };
    assert.equal(report.status, parsed.healthy ? 0 : 1);
    assert.ok(parsed.checks.length > 2);
    assert.match(cli(["doctor"]).out, /safe-chain-guard doctor/);
  });
  // Without Safe Chain it must not look healthy
  withGuard((home, cli) => {
    fs.rmSync(path.join(home, ".safe-chain"), { recursive: true });
    assert.equal(cli(["doctor"]).status, 1);
  });
});
