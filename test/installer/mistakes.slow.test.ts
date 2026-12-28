import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { getConfigPath } from "../../src/installer.ts";
import type { HarnessKind } from "../../src/types.ts";

/** Mistakes of the user: a broken settings file, a wrong option. Nothing may be installed by accident. */

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
const AGENTS: HarnessKind[] = ["antigravity", "claude", "codex"];

type Cli = (...args: string[]) => { status: number | null; out: string; err: string };

function withHome(run: (home: string, cli: Cli) => void): void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "scg-installer-"));
  try {
    run(home, (...args) => {
      const env = { ...process.env, HOME: home, USERPROFILE: home };
      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], {
        env,
        encoding: "utf8",
      });
      return { status, out: stdout, err: stderr };
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function write(file: string, text: string): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

const filesIn = (folder: string): string[] =>
  fs
    .readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

test("a broken settings file is named in one sentence, and nothing is installed for any agent", () => {
  for (const broken of ['{"hooks": {', "[]", '{\n  // my model\n  "model": "opus",\n}\n']) {
    withHome((home, cli) => {
      const file = write(getConfigPath("codex", home), broken);
      for (const command of ["install", "uninstall"]) {
        const { status, out, err } = cli(command, "--all");
        assert.deepEqual([status, out], [1, ""], command);
        assert.equal(err.trim().split("\n").length, 1, err);
        assert.ok(err.includes(file), err);
        assert.deepEqual(filesIn(home), ["hooks.json"]);
        assert.equal(fs.readFileSync(file, "utf8"), broken);
      }
    });
  }
});

test("uninstalling removes nothing when the settings of another agent are broken", () => {
  withHome((home, cli) => {
    cli("install", "--claude");
    const claude = fs.readFileSync(getConfigPath("claude", home), "utf8");
    write(getConfigPath("codex", home), "{");
    assert.equal(cli("uninstall", "--all").status, 1);
    assert.equal(fs.readFileSync(getConfigPath("claude", home), "utf8"), claude);
    assert.match(cli("uninstall", "--claude").out, /^Removed claude/);
  });
});

test("settings that are a link stay a link", { skip: process.platform === "win32" }, () => {
  withHome((home, cli) => {
    const real = write(path.join(home, "dotfiles", "claude.json"), '{"model":"opus"}');
    const link = getConfigPath("claude", home);
    fs.mkdirSync(path.dirname(link));
    fs.symlinkSync("../dotfiles/claude.json", link);
    // The target of this one does not exist yet
    fs.mkdirSync(path.dirname(getConfigPath("codex", home)));
    fs.symlinkSync("../dotfiles/codex.json", getConfigPath("codex", home));

    assert.equal(cli("install", "--all").status, 0);
    for (const agent of ["claude", "codex"] as const) {
      assert.ok(fs.lstatSync(getConfigPath(agent, home)).isSymbolicLink(), agent);
      assert.match(fs.readFileSync(getConfigPath(agent, home), "utf8"), /cli\.ts/);
    }
    assert.equal(JSON.parse(fs.readFileSync(real, "utf8")).model, "opus");
    assert.deepEqual(filesIn(path.join(home, "dotfiles")), ["claude.json", "codex.json"]);
  });
});

test("an unknown option stops the command", () => {
  withHome((home, cli) => {
    for (const command of ["install", "uninstall"]) {
      for (const wrong of ["--dryrun", "--dry_run", "claude", "-n", "--claude=yes"]) {
        const { status, err } = cli(command, "--claude", wrong);
        assert.equal(status, 1, wrong);
        assert.ok(err.includes(`'${wrong}'`), err);
      }
      assert.equal(cli(command, "--claude", "--mode", "--dryrun").status, 1);
    }
    assert.deepEqual(filesIn(home), []);
    assert.equal(cli("install", "--all", "--mode", "safe", "--dry-run").status, 0);
    assert.equal(cli("install", "--claude", "--mode=strict", "--dry-run").status, 0);
  });
});

test("asking for help installs and removes nothing", () => {
  withHome((home, cli) => {
    for (const args of [["--help"], ["--claude", "--help"], ["-h", "--all"]]) {
      const { status, out } = cli("install", ...args);
      assert.equal(status, 0);
      assert.match(out, /Usage:[\s\S]*install \(--antigravity/);
      assert.deepEqual(filesIn(home), []);
    }
    cli("install", "--all");
    const before = AGENTS.map((agent) => fs.readFileSync(getConfigPath(agent, home), "utf8"));
    assert.match(cli("uninstall", "--all", "--help").out, /Usage:/);
    assert.deepEqual(
      AGENTS.map((agent) => fs.readFileSync(getConfigPath(agent, home), "utf8")),
      before,
    );
  });
});
