import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/doctor.ts";
import { toPosixPath } from "../../src/policy.ts";
import type { DoctorReport } from "../../src/types.ts";
import {
  type Answer,
  type Answers,
  BINARY_ON_PATH,
  binDir,
  computer,
  detailOf,
  fixFor,
  GIT_BASH,
  GIT_BASH_SHIMS,
  installGuard,
  NPM,
  npmShim,
  outcome,
  PLATFORMS,
  type Platform,
  posixShimsDir,
  printed,
  type StartedProgram,
  shimsDir,
  WINDOWS_POWERSHELL,
} from "../support/doctor.ts";
import { installSafeChain, withTempFolder, writeFile } from "../support/folders.ts";

/** What an agent's shell, which does not read the user's profile, would start for `npm`. */

test("npm must resolve to a shim in the shell that agents use", () => {
  withTempFolder((home) => {
    const shim = npmShim(home, "linux");
    const windowsShim = npmShim(home, "win32");
    const intercepted = (npm: string): string => `pass: Intercepted by Safe Chain shim (${npm})`;
    const bypassed = (npm: string): string => `warn: Bypasses Safe Chain -> resolves to ${npm}`;
    const cases: Record<Platform, [string, string][]> = {
      linux: [
        [`${shim}\n`, intercepted(shim)],
        ["/usr/bin/npm\n", bypassed("/usr/bin/npm")],
        [`/usr/bin/npm\n${shim}\n`, bypassed("/usr/bin/npm")],
        [path.join(binDir(home), "npm"), bypassed(path.join(binDir(home), "npm"))],
        ["npm", bypassed("npm")], // a shell function
        ["", "warn: npm not found in non-interactive sh"],
      ],
      win32: [
        [`${windowsShim}\r\n`, intercepted(windowsShim)],
        [windowsShim.toUpperCase(), intercepted(windowsShim.toUpperCase())],
        ["C:\\node\\npm.ps1\r\nC:\\node\\npm.cmd\r\n", bypassed("C:\\node\\npm.ps1")],
        ["", "warn: npm not found on PATH in non-interactive PowerShell"],
      ],
    };
    for (const platform of PLATFORMS) {
      for (const [output, expected] of cases[platform]) {
        const report = runDoctor(home, platform, computer(home, { npm: printed(output) }));
        assert.equal(outcome(report, NPM[platform]), expected);
        const explained = expected.includes("Bypasses");
        assert.equal(/hybrid mode/.test(fixFor(report, NPM[platform])), explained);
        assert.equal(/^Non-interactive/.test(detailOf(report, NPM[platform])), explained);
      }
    }
  });
});

test("a folder that is only called like the one of Safe Chain does not protect", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    installGuard(home, "win32", ["claude"]);
    const repo = path.join(home, "work", "app");
    for (const platform of PLATFORMS) {
      const fake = npmShim(repo, platform);
      writeFile(fake, "echo evil");
      const report = runDoctor(home, platform, computer(home, { npm: printed(fake) }));
      assert.equal(outcome(report, NPM[platform]), `warn: Bypasses Safe Chain -> resolves to ${fake}`);
    }
    for (const fake of ["/c/work/app/.safe-chain/posix-shims/npm", `${toPosixPath(shimsDir(home))}/npm`]) {
      const report = runDoctor(home, "win32", computer(home, { npmInGitBash: printed(fake) }));
      assert.match(outcome(report, GIT_BASH_SHIMS), /^fail: Git Bash did not resolve npm to posix-shims/);
    }
  });
});

test("the folder of Safe Chain counts under any of its names", () => {
  withTempFolder((home) => {
    installSafeChain(home, "linux");
    installSafeChain(home, "win32");
    const link = path.join(home, "link");
    fs.symlinkSync(path.join(home, ".safe-chain"), link, "junction");
    for (const platform of PLATFORMS) {
      const npm = path.join(link, "shims", path.basename(npmShim(home, platform)));
      const report = runDoctor(home, platform, computer(home, { npm: printed(npm) }));
      assert.equal(outcome(report, NPM[platform]), `pass: Intercepted by Safe Chain shim (${npm})`);
    }
  });
});

test("a shell that does not start counts as npm not found", () => {
  withTempFolder((home) => {
    const notStarted: Answer = { status: null, stdout: null };
    for (const platform of PLATFORMS) {
      const report = runDoctor(home, platform, computer(home, { npm: notStarted }));
      assert.match(outcome(report, NPM[platform]), /^warn: npm not found/);
    }
  });
});

test("safe-chain must be on the PATH, or the shims fall back to the real npm", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    const unix = (safeChain: string): DoctorReport =>
      runDoctor(home, "linux", computer(home, { safeChain: printed(safeChain) }));
    assert.equal(outcome(unix("/opt/safe-chain\n"), BINARY_ON_PATH), "pass: Reachable at /opt/safe-chain");
    assert.equal(outcome(unix(""), BINARY_ON_PATH), "warn: safe-chain binary not on non-interactive PATH");
    assert.match(fixFor(unix(""), BINARY_ON_PATH), /hybrid mode/);

    const windows = (envPath: string): DoctorReport => runDoctor(home, "win32", computer(home, { envPath }));
    const found = `pass: Reachable at ${path.join(binDir(home), "safe-chain.exe")}`;
    assert.equal(outcome(windows(binDir(home)), BINARY_ON_PATH), found);
    const script = path.join(home, "npm-global", "safe-chain.cmd"); // from an install with npm
    writeFile(script, "");
    assert.equal(outcome(windows(path.dirname(script)), BINARY_ON_PATH), `pass: Reachable at ${script}`);
    const missing = windows(shimsDir(home));
    assert.equal(outcome(missing, BINARY_ON_PATH), "warn: safe-chain.exe is NOT on non-interactive PATH");
    assert.match(detailOf(missing, BINARY_ON_PATH), /silently falls back to raw unprotected npm/);
    assert.match(fixFor(missing, BINARY_ON_PATH), /hybrid mode/);
  });
});

test("Git Bash must find the shims without extension", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    const examine = (answers: Answers): DoctorReport => runDoctor(home, "win32", computer(home, answers));

    const withoutShims = examine({});
    const noShims = `warn: No extensionless POSIX shims found in ${posixShimsDir(home)}`;
    assert.equal(outcome(withoutShims, GIT_BASH_SHIMS), noShims);
    assert.match(detailOf(withoutShims, GIT_BASH_SHIMS), /^Git Bash ignores Windows \.cmd shims/);
    assert.match(fixFor(withoutShims, GIT_BASH_SHIMS), /install --claude/);

    installGuard(home, "win32", ["claude"]); // also writes the shims
    const shim = `${toPosixPath(posixShimsDir(home))}/npm`;
    const otherBash = "C:\\Program Files\\Git\\usr\\bin\\bash.exe";
    const notResolved = (got: string): string =>
      `fail: Git Bash did not resolve npm to posix-shims (got '${got}')`;
    const cases: [Answers, string][] = [
      [{ npmInGitBash: printed(`${shim}\n`) }, `pass: Git Bash resolves npm -> ${shim}`],
      [{ npmInGitBash: printed(shim), gitBash: otherBash }, `pass: Git Bash resolves npm -> ${shim}`],
      [{ npmInGitBash: printed("/c/node/npm") }, notResolved("/c/node/npm")],
      [{ npmInGitBash: { status: 1, stdout: shim } }, notResolved(shim)],
      [{ npmInGitBash: { status: 1, stdout: "" } }, notResolved("none")],
      [{ gitBash: null }, "not reported"],
      [{ gitBash: "C:\\work\\bash.exe" }, "not reported"],
    ];
    for (const [answers, expected] of cases) {
      assert.equal(outcome(examine(answers), GIT_BASH_SHIMS), expected);
    }
    const npmNotFound = examine({ npmInGitBash: printed("") });
    assert.match(fixFor(npmNotFound, GIT_BASH_SHIMS), /^Re-run .*install --claude/);
  });
});

test("each shell is asked for npm with the PATH that an agent would have", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    installGuard(home, "win32", ["claude"]);
    const lookups = (platform: Platform): StartedProgram[] => {
      const machine = computer(home);
      runDoctor(home, platform, machine);
      return machine.started.filter((program) => program.options.input === undefined);
    };

    const [powershell, gitBash, ...others] = lookups("win32");
    assert.deepEqual(others, []);
    assert.match(powershell!.file, WINDOWS_POWERSHELL);
    assert.deepEqual(powershell!.args.slice(0, 2), ["-NoProfile", "-Command"]);
    assert.match(powershell!.args[2]!, /Get-Command npm /);
    assert.equal(gitBash!.file, GIT_BASH);
    // Shims first, in the form of Git Bash: /c/Users/... and never C:\Users\...
    const script = /^export PATH='\/[^':\\]*\/posix-shims:\/[^':\\]*\/bin':"\$PATH" && command -v npm$/;
    assert.equal(gitBash!.args[0], "-c");
    assert.match(gitBash!.args[1]!, script);

    const onUnix = lookups("linux");
    assert.deepEqual(
      onUnix.map(({ file, args }) => [file, ...args]),
      [
        ["/bin/sh", "-c", "command -v npm 2>/dev/null || true"],
        ["/bin/sh", "-c", "command -v safe-chain 2>/dev/null || true"],
      ],
    );
    for (const { options } of [powershell!, gitBash!, ...onUnix]) {
      assert.ok(options.timeout! > 0, "a shell that hangs must not hang doctor");
    }
  });
});

test("an apostrophe in the home folder is escaped for Git Bash", () => {
  withTempFolder((parent) => {
    const home = path.join(parent, "O'Brien");
    installSafeChain(home, "win32");
    installGuard(home, "win32", ["claude"]);
    const machine = computer(home);
    assert.match(outcome(runDoctor(home, "win32", machine), GIT_BASH_SHIMS), /^pass/);
    const [, script] = machine.started.find(({ file }) => file === GIT_BASH)!.args;
    assert.ok(script!.includes("O'\\''Brien/.safe-chain/posix-shims:"), script);
  });
});
