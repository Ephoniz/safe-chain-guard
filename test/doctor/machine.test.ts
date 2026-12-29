import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { findOnWindowsPath, runDoctor } from "../../src/doctor.ts";
import { installHooks } from "../../src/installer.ts";
import { computer, installGuard, PLATFORMS } from "../support/doctor.ts";
import { installSafeChain, withEnv, withTempFolder, writeFile } from "../support/folders.ts";
import { insideHostileRepository } from "../support/hostile-repository.ts";

/** How doctor starts programs, and which ones: never one that a repository could have replaced. */

test("the Windows PATH is searched in order, with quotes and spaces around its entries", () => {
  withTempFolder((home) => {
    const empty = path.join(home, "empty");
    const first = path.join(home, "first");
    const second = path.join(home, "second");
    fs.mkdirSync(empty);
    writeFile(path.join(first, "safe-chain.cmd"), "");
    writeFile(path.join(second, "safe-chain.exe"), "");
    const names = ["safe-chain.exe", "safe-chain.cmd"];
    const search = (envPath: string): string | null => findOnWindowsPath(names, envPath);

    assert.equal(search(`${empty};${first};${second}`), path.join(first, "safe-chain.cmd"));
    assert.equal(search(` "${second}" ;${first}`), path.join(second, "safe-chain.exe"));
    assert.equal(search(empty), null);
    assert.equal(search(""), null);
  });
});

/** What doctor starts on a computer where nothing answers. Fails if a repository could replace it. */
function programsStartedByDoctor(home: string, platform: "linux" | "win32"): string[] {
  const started: string[] = [];
  runDoctor(home, platform, {
    envPath: ".;tools",
    fileExists: () => true,
    startProgram: (file, _args, options) => {
      assert.notEqual(options.shell, true, "Node would choose the shell");
      const program = typeof options.shell === "string" ? options.shell : file;
      assert.match(program, platform === "win32" ? /^[A-Z]:\\/i : /^\//, "started without its full path");
      assert.equal(options.cwd, home, program);
      assert.equal(options.env?.NoDefaultCurrentDirectoryInExePath, "1", program);
      started.push(path.win32.basename(program));
      return { status: 0, stdout: "" };
    },
  });
  return started;
}

test("no program is started from the current folder", () => {
  insideHostileRepository((home) => {
    // PATH entries that mean the current folder are not searched
    for (const entry of ["", " ", ".", ".\\", '"."', "tools", ".\\tools", "C:", "C:tools"]) {
      assert.equal(findOnWindowsPath(["safe-chain.exe"], entry), null, `PATH entry '${entry}'`);
    }

    const guard = { cliPath: "/opt/safe-chain-guard/dist/cli.js", nodeExecPath: "/opt/node", homeDir: home };
    installHooks({ ...guard, targets: ["antigravity", "claude", "codex"] });
    fs.mkdirSync(path.join(home, ".safe-chain", "posix-shims"), { recursive: true });
    fs.writeFileSync(path.join(home, ".safe-chain", "posix-shims", "npm"), "");
    assert.deepEqual(programsStartedByDoctor(home, "linux"), ["sh", "sh", "sh", "sh", "sh"]);
    const onWindows = ["powershell.exe", "bash.exe", "cmd.exe", "cmd.exe", "powershell.exe"];
    assert.deepEqual(programsStartedByDoctor(home, "win32"), onWindows);
  });
});

test("programs are started without a window, and with the environment of doctor", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    installGuard(home, "win32");
    withEnv({ SCG_TEST: "kept" }, () => {
      for (const platform of PLATFORMS) {
        const machine = computer(home);
        runDoctor(home, platform, machine);
        for (const { file, options } of machine.started) {
          assert.equal(options.env?.SCG_TEST, "kept", file);
          assert.equal(options.windowsHide, true, file);
        }
      }
    });
  });
});
