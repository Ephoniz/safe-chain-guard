import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath } from "../../src/installer.ts";
import { AGENTS } from "../support/agents.ts";
import { withGuard } from "../support/command-line.ts";
import { writeFile } from "../support/folders.ts";

/** Mistakes of the user: a broken settings file, a wrong option. Nothing may be installed by accident. */

/** The names of all files in a folder, without those of Safe Chain. */
const filesIn = (folder: string): string[] =>
  fs
    .readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((name) => !name.startsWith(".safe-chain") && !fs.lstatSync(path.join(folder, name)).isDirectory())
    .map((name) => path.basename(name))
    .sort();

test("a broken settings file is named in one sentence, and nothing is installed for any agent", () => {
  for (const broken of ['{"hooks": {', "[]", '{\n  // my model\n  "model": "opus",\n}\n']) {
    withGuard((home, cli) => {
      const file = getConfigPath("codex", home);
      writeFile(file, broken);
      for (const command of ["install", "uninstall"]) {
        const { status, out, err } = cli([command, "--all"]);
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
  withGuard((home, cli) => {
    cli(["install", "--claude"]);
    const claude = fs.readFileSync(getConfigPath("claude", home), "utf8");
    writeFile(getConfigPath("codex", home), "{");
    assert.equal(cli(["uninstall", "--all"]).status, 1);
    assert.equal(fs.readFileSync(getConfigPath("claude", home), "utf8"), claude);
    assert.match(cli(["uninstall", "--claude"]).out, /^Removed claude/);
  });
});

test("settings that are a link stay a link", { skip: process.platform === "win32" }, () => {
  withGuard((home, cli) => {
    const real = path.join(home, "dotfiles", "claude.json");
    writeFile(real, '{"model":"opus"}');
    const link = getConfigPath("claude", home);
    fs.mkdirSync(path.dirname(link));
    fs.symlinkSync("../dotfiles/claude.json", link);
    // The target of this one does not exist yet
    fs.mkdirSync(path.dirname(getConfigPath("codex", home)));
    fs.symlinkSync("../dotfiles/codex.json", getConfigPath("codex", home));

    assert.equal(cli(["install", "--all"]).status, 0);
    for (const agent of ["claude", "codex"] as const) {
      assert.ok(fs.lstatSync(getConfigPath(agent, home)).isSymbolicLink(), agent);
      assert.match(fs.readFileSync(getConfigPath(agent, home), "utf8"), /cli\.ts/);
    }
    assert.equal(JSON.parse(fs.readFileSync(real, "utf8")).model, "opus");
    assert.deepEqual(filesIn(path.join(home, "dotfiles")), ["claude.json", "codex.json"]);
  });
});

test("an unknown option stops the command", () => {
  withGuard((home, cli) => {
    for (const command of ["install", "uninstall"]) {
      for (const wrong of ["--dryrun", "--dry_run", "claude", "-n", "--claude=yes"]) {
        const { status, err } = cli([command, "--claude", wrong]);
        assert.equal(status, 1, wrong);
        assert.ok(err.includes(`'${wrong}'`), err);
      }
      assert.equal(cli([command, "--claude", "--mode", "--dryrun"]).status, 1);
    }
    assert.deepEqual(filesIn(home), []);
    assert.equal(cli(["install", "--all", "--mode", "safe", "--dry-run"]).status, 0);
    assert.equal(cli(["install", "--claude", "--mode=strict", "--dry-run"]).status, 0);
  });
});

test("asking for help installs and removes nothing", () => {
  withGuard((home, cli) => {
    for (const args of [["--help"], ["--claude", "--help"], ["-h", "--all"]]) {
      const { status, out } = cli(["install", ...args]);
      assert.equal(status, 0);
      assert.match(out, /Usage:[\s\S]*install \(--antigravity/);
      assert.deepEqual(filesIn(home), []);
    }
    cli(["install", "--all"]);
    const before = AGENTS.map((agent) => fs.readFileSync(getConfigPath(agent, home), "utf8"));
    assert.match(cli(["uninstall", "--all", "--help"]).out, /Usage:/);
    assert.deepEqual(
      AGENTS.map((agent) => fs.readFileSync(getConfigPath(agent, home), "utf8")),
      before,
    );
  });
});
