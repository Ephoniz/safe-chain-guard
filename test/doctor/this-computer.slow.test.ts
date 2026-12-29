import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { launchHook, type Machine, runDoctor } from "../../src/doctor.ts";
import { installHooks } from "../../src/installer.ts";
import { AGENTS } from "../support/agents.ts";
import {
  BINARY_ON_PATH,
  binDir,
  computer,
  GIT_BASH,
  HOOKS,
  HOOKS_FAILED,
  HOOKS_WORK,
  installGuard,
  outcome,
  posixShimsDir,
} from "../support/doctor.ts";
import { installSafeChain, withEnv, withTempFolder } from "../support/folders.ts";
import { insideHostileRepository } from "../support/hostile-repository.ts";

/** Doctor with the real programs of this computer, instead of prepared answers. */

test("without arguments, doctor checks this computer", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    withEnv({ HOME: home, USERPROFILE: home, PATH: binDir(home) }, () => {
      const report = runDoctor();
      assert.equal(report.platform, process.platform);
      assert.equal(report.safeChain.binDir, binDir(home));
      // The PATH of this process and the real disk
      const found = `pass: Reachable at ${path.join(binDir(home), "safe-chain.exe")}`;
      assert.equal(outcome(runDoctor(home, "win32"), BINARY_ON_PATH), found);
    });
    withEnv({ PATH: undefined }, () => {
      assert.match(outcome(runDoctor(home, "win32"), BINARY_ON_PATH), /^warn: safe-chain\.exe is NOT on/);
    });
  });
});

test("a program in the current folder is not started as a hook", () => {
  insideHostileRepository(() => {
    // The first line shows that the decoy does run without the protection
    assert.match(spawnSync("decoy", { shell: true, encoding: "utf8" }).stdout, /DECOY/);
    assert.doesNotMatch(launchHook("claude", "decoy", "").stdout, /DECOY/);
  });
});

// On Windows no shell is sure to be installed that could run the script
const NEEDS_SH = { skip: process.platform === "win32" };

test("the script for Git Bash finds npm in a home folder with an apostrophe", NEEDS_SH, () => {
  withTempFolder((parent) => {
    const home = path.join(parent, "O'Brien");
    installSafeChain(home, "win32");
    installGuard(home, "win32", ["claude"]);
    const machine = computer(home);
    runDoctor(home, "win32", machine);
    const [, script] = machine.started.find(({ file }) => file === GIT_BASH)!.args;
    const npm = path.join(posixShimsDir(home), "npm");
    fs.chmodSync(npm, 0o755);
    assert.equal(spawnSync("/bin/sh", ["-c", script!], { encoding: "utf8" }).stdout, `${npm}\n`);
  });
});

test("the hook command of Codex works from a path with spaces", () => {
  withTempFolder((home) => {
    const cliPath = path.join(home, "with space", "safe-chain-guard", "dist", "cli.js");
    fs.mkdirSync(path.dirname(cliPath), { recursive: true });
    fs.writeFileSync(
      cliPath,
      'const fs = require("node:fs"); console.log(process.argv.slice(2).join(" ") + "|" + fs.readFileSync(0, "utf8"));',
    );
    installHooks({ targets: ["codex"], cliPath, homeDir: home });
    const config = JSON.parse(fs.readFileSync(path.join(home, ".codex", "hooks.json"), "utf8"));
    const res = launchHook("codex", config.hooks.PreToolUse[0].hooks[0].command, "payload");
    assert.equal(res.status, 0);
    assert.equal(res.stdout, "hook --harness codex|payload");
  });
});

/** Every Windows has PowerShell, but a reduced one may not, and Codex starts its hooks with it. */
function canStartCodexHooks(): boolean {
  if (process.platform !== "win32") return true;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  return fs.existsSync(path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"));
}

test("the real CLI denies what doctor sends, and a hook that is gone is noticed", () => {
  const targets = AGENTS.filter((agent) => agent !== "codex" || canStartCodexHooks());
  const labels = canStartCodexHooks() ? "Antigravity, Claude Code, Codex CLI" : "Antigravity, Claude Code";
  withTempFolder((home) => {
    const simulated = computer(home);
    const machine: Machine = {
      ...simulated,
      startProgram: (file, args, options) =>
        (options.input === undefined ? simulated.startProgram : spawnSync)(file, args, options),
    };
    const examine = (): string => outcome(runDoctor(home, process.platform, machine), HOOKS);

    withEnv({ HOME: home, USERPROFILE: home }, () => {
      const realCli = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
      installHooks({ targets, homeDir: home, cliPath: realCli });
      assert.equal(examine(), `${HOOKS_WORK} ${labels}`);

      const deletedCli = path.join(home, "safe-chain-guard", "dist", "cli.js");
      installHooks({ targets: ["claude"], homeDir: home, cliPath: deletedCli });
      assert.equal(examine(), `${HOOKS_FAILED} Claude Code`);
    });
  });
});
