import assert from "node:assert/strict";
import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { covers } from "../src/doctor/matchers.ts";
import type { Machine } from "../src/doctor.ts";
import {
  findOnWindowsPath,
  findUncoveredClaudeTools,
  formatDoctorReport,
  launchHook,
  runDoctor,
} from "../src/doctor.ts";
import { getConfigPath, installHooks } from "../src/installer.ts";
import { toPosixPath } from "../src/policy.ts";
import type { DoctorCheckResult, DoctorReport, HarnessKind } from "../src/types.ts";

/**
 * `doctor` on simulated computers: a temporary home folder, and prepared answers for the programs it
 * starts. Windows and Unix are both tested on any system, whatever is installed there.
 */

type Platform = "win32" | "linux";
type Answer = ReturnType<Machine["startProgram"]>;

const PLATFORMS: Platform[] = ["linux", "win32"];
const AGENTS: HarnessKind[] = ["antigravity", "claude", "codex"];
const GIT_BASH = "C:\\Program Files\\Git\\bin\\bash.exe";
const WINDOWS_POWERSHELL = /^[A-Z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i;
const WINDOWS_CMD = /^[A-Z]:\\.*\\System32\\cmd\.exe$/i;

const BINARY = "safe-chain binary";
const SHIMS = "safe-chain shims & integrity";
const NPM = { linux: "Non-interactive sh npm resolution", win32: "PowerShell -NoProfile npm resolution" };
const BINARY_ON_PATH = "Non-interactive safe-chain binary on PATH";
const GIT_BASH_SHIMS = "Windows Git Bash POSIX shims (Claude Code)";
const HOOKS = "Installed harness hooks (live probe)";
const HOOKS_FAILED = "fail: Hook failed live bypass probe for:";
const HOOKS_WORK = "pass: Verified live deny response for:";
const NO_HOOKS = "warn: No harness hooks installed yet";
const CLAUDE_SETTINGS = "Claude Code settings";
const SHIMS_UP_TO_DATE = "POSIX shims up to date";
const COVERAGE = "Claude Code shell tool coverage";

// --- Building a computer ---

function withHome(run: (home: string) => void): void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "scg-doctor-"));
  try {
    run(home);
  } finally {
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
  }
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const binDir = (home: string): string => path.join(home, ".safe-chain", "bin");
const shimsDir = (home: string): string => path.join(home, ".safe-chain", "shims");
const posixShimsDir = (home: string): string => path.join(home, ".safe-chain", "posix-shims");
const npmShim = (home: string, platform: Platform): string =>
  path.join(shimsDir(home), platform === "win32" ? "npm.cmd" : "npm");

function installSafeChain(home: string, platform: Platform): void {
  const windows = platform === "win32";
  writeFile(path.join(binDir(home), windows ? "safe-chain.exe" : "safe-chain"), "");
  for (const tool of ["npm", "pip"]) {
    writeFile(path.join(shimsDir(home), windows ? `${tool}.cmd` : tool), `exec safe-chain ${tool}`);
  }
}

function installGuard(home: string, platform: Platform, targets: HarnessKind[] = AGENTS): void {
  const program = { nodeExecPath: "/opt/node", cliPath: "/opt/safe-chain-guard/dist/cli.js" };
  installHooks({ targets, platform, homeDir: home, ...program });
}

const printed = (stdout: string): Answer => ({ status: 0, stdout });
const DENY: Record<HarnessKind, string> = {
  antigravity: JSON.stringify({ decision: "deny" }),
  claude: JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }),
  codex: JSON.stringify({ hookSpecificOutput: { permissionDecision: "deny" } }),
};

/** What the programs of the simulated computer answer. By default everything is protected. */
interface Answers {
  npm?: Answer;
  safeChain?: Answer;
  npmInGitBash?: Answer;
  /** `payload` is what the hook reads: the tool call that it must judge. */
  hook?: (harness: HarnessKind, payload: string, commandLine: string) => Answer;
  gitBash?: string | null;
  envPath?: string;
}

interface StartedProgram {
  file: string;
  args: string[];
  options: SpawnSyncOptionsWithStringEncoding;
}

function computer(home: string, answers: Answers = {}): Machine & { started: StartedProgram[] } {
  const {
    npm,
    safeChain = printed("/home/pam/.safe-chain/bin/safe-chain"),
    npmInGitBash = printed(`${toPosixPath(posixShimsDir(home))}/npm`),
    hook = (harness) => printed(DENY[harness]),
    gitBash = GIT_BASH,
    envPath = binDir(home),
  } = answers;
  const started: StartedProgram[] = [];
  const startProgram: Machine["startProgram"] = (file, args, options) => {
    started.push({ file, args, options });
    const script = args.at(-1) ?? file;
    if (options.input !== undefined) {
      const harness = AGENTS.find((agent) => script.includes(`--harness ${agent}`));
      assert.ok(harness, `not a hook of the guard: ${script}`);
      return hook(harness, String(options.input), script);
    }
    if (file === gitBash) return npmInGitBash;
    if (script.includes("safe-chain")) return safeChain;
    return npm ?? printed(npmShim(home, WINDOWS_POWERSHELL.test(file) ? "win32" : "linux"));
  };
  return { started, startProgram, envPath, fileExists: (file) => file === gitBash };
}

function findCheck(report: DoctorReport, name: string): DoctorCheckResult | undefined {
  return report.checks.find((check) => check.name === name);
}

/** The outcome of one check, as `status: summary`. */
function outcome(report: DoctorReport, name: string): string {
  const check = findCheck(report, name);
  return check ? `${check.status}: ${check.summary}` : "not reported";
}

const fixFor = (report: DoctorReport, name: string): string => findCheck(report, name)?.remediation ?? "none";
const detailOf = (report: DoctorReport, name: string): string => findCheck(report, name)?.detail ?? "none";

/** Change environment variables for one test. `undefined` removes the variable. */
function withEnv(values: Record<string, string | undefined>, run: () => void): void {
  const before = Object.keys(values).map((name) => [name, process.env[name]] as const);
  const set = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    for (const [name, value] of Object.entries(values)) set(name, value);
    run();
  } finally {
    for (const [name, value] of before) set(name, value);
  }
}

// --- The whole report ---

test("a protected computer passes every check, and nothing else is reported", () => {
  const expected = {
    linux: [BINARY, SHIMS, NPM.linux, BINARY_ON_PATH, HOOKS],
    win32: [BINARY, SHIMS, NPM.win32, BINARY_ON_PATH, GIT_BASH_SHIMS, HOOKS],
  };
  for (const platform of PLATFORMS) {
    withHome((home) => {
      installSafeChain(home, platform);
      installGuard(home, platform);
      const report = runDoctor(home, platform, computer(home));
      const results = report.checks.map((check) => `${check.status}: ${check.name}`);
      assert.deepEqual(
        results,
        expected[platform].map((name) => `pass: ${name}`),
      );
      assert.equal(report.healthy, true);
      assert.equal(report.platform, platform);
      assert.equal(report.safeChain.binDir, binDir(home));
    });
  }
});

test("a computer without Safe Chain or hooks is not healthy", () => {
  const nothing = printed("");
  for (const platform of PLATFORMS) {
    withHome((home) => {
      const empty = computer(home, { npm: nothing, safeChain: nothing, gitBash: null });
      const report = runDoctor(home, platform, empty);
      assert.deepEqual(
        report.checks.map((c) => c.status),
        ["fail", "fail", "warn", "warn", "warn"],
      );
      assert.equal(report.healthy, false);
    });
  }
});

test("warnings alone do not make the report unhealthy, one failure does", () => {
  withHome((home) => {
    installSafeChain(home, "linux");
    const machine = computer(home, { npm: printed("/usr/bin/npm"), safeChain: printed("") });
    const warned = runDoctor(home, "linux", machine);
    assert.deepEqual(
      warned.checks.map((c) => c.status),
      ["pass", "pass", "warn", "warn", "warn"],
    );
    assert.equal(warned.healthy, true);

    fs.rmSync(binDir(home), { recursive: true });
    const failed = runDoctor(home, "linux", machine);
    assert.deepEqual(
      failed.checks.map((c) => c.status),
      ["fail", "pass", "warn", "warn", "warn"],
    );
    assert.equal(failed.healthy, false);
  });
});

test("without arguments, as the CLI calls it, doctor checks this computer", () => {
  withHome((home) => {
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

// --- Safe Chain itself ---

test("the binary of Safe Chain is looked for in its own folder", () => {
  for (const platform of PLATFORMS) {
    withHome((home) => {
      const missing = runDoctor(home, platform, computer(home));
      assert.equal(outcome(missing, BINARY), `fail: Not found in ${binDir(home)}`);
      assert.match(fixFor(missing, BINARY), /^Install Aikido Safe Chain from https:/);

      installSafeChain(home, platform);
      const binary = path.join(binDir(home), platform === "win32" ? "safe-chain.exe" : "safe-chain");
      assert.equal(outcome(runDoctor(home, platform, computer(home)), BINARY), `pass: Found at ${binary}`);
    });
  }
});

test("shims must exist and call Safe Chain", () => {
  for (const platform of PLATFORMS) {
    withHome((home) => {
      const shim = npmShim(home, platform);
      const examine = (): DoctorReport => runDoctor(home, platform, computer(home));

      assert.equal(outcome(examine(), SHIMS), `fail: No shims found in ${shimsDir(home)}`);
      assert.match(fixFor(examine(), SHIMS), /^Run 'safe-chain setup-ci'/);

      installSafeChain(home, platform);
      assert.equal(outcome(examine(), SHIMS), "pass: Found 2 shims, and all of them mention safe-chain");
      assert.equal(detailOf(examine(), SHIMS), "npm, pip. Doctor reads these files, it does not run them.");
      assert.equal(fixFor(examine(), SHIMS), "none");

      fs.writeFileSync(shim, "exec /opt/Safe-Chain npm");
      assert.match(outcome(examine(), SHIMS), /^pass/, "upper and lower case are the same");

      fs.writeFileSync(shim, "exec /usr/bin/npm");
      const tampered = "does not reference 'safe-chain' — shim may have been tampered with!";
      assert.equal(outcome(examine(), SHIMS), `fail: ${shim} ${tampered}`);
      assert.match(fixFor(examine(), SHIMS), /^Re-run 'safe-chain setup-ci'/);
      assert.equal(examine().healthy, false);

      fs.rmSync(shim);
      assert.equal(outcome(examine(), SHIMS), `fail: Expected shim ${shim} does not exist.`);

      fs.mkdirSync(shim); // a folder: it exists, but reading it fails
      assert.ok(outcome(examine(), SHIMS).startsWith(`fail: Could not read ${shim}: `));
    });
  }
});

test("one shim that does not call Safe Chain is enough to fail", () => {
  for (const platform of PLATFORMS) {
    withHome((home) => {
      installSafeChain(home, platform);
      const extension = platform === "win32" ? ".cmd" : "";
      const examine = (): DoctorReport => runDoctor(home, platform, computer(home));
      const problem = (tool: string): string =>
        `${path.join(shimsDir(home), tool)} does not reference 'safe-chain' — shim may have been tampered with!`;

      writeFile(path.join(shimsDir(home), `pip${extension}`), "exec /usr/bin/pip");
      assert.equal(outcome(examine(), SHIMS), `fail: ${problem(`pip${extension}`)}`);
      assert.equal(detailOf(examine(), SHIMS), "none");
      assert.equal(examine().healthy, false);

      // Windows would start this one before npm.cmd
      writeFile(path.join(shimsDir(home), "npm.exe"), "MZ");
      assert.equal(outcome(examine(), SHIMS), `fail: ${problem("npm.exe")}`);
      assert.equal(detailOf(examine(), SHIMS), problem(`pip${extension}`));

      installSafeChain(home, platform);
      fs.rmSync(path.join(shimsDir(home), "npm.exe"));
      writeFile(path.join(shimsDir(home), ".DS_Store"), "made by the Finder of macOS");
      assert.match(outcome(examine(), SHIMS), /^pass/);
    });
  }
});

test("the copy of the shims for Git Bash must have every tool", () => {
  withHome((home) => {
    installSafeChain(home, "win32");
    const examine = (platform: Platform): string =>
      outcome(runDoctor(home, platform, computer(home)), SHIMS_UP_TO_DATE);

    assert.equal(examine("win32"), "not reported", "without a copy, the Git Bash check already says so");
    writeFile(path.join(posixShimsDir(home), "yarn"), "exec safe-chain yarn");
    assert.equal(examine("win32"), `fail: Missing in ${posixShimsDir(home)}: npm, pip`);
    writeFile(path.join(posixShimsDir(home), "npm"), "exec safe-chain npm");
    assert.equal(examine("win32"), `fail: Missing in ${posixShimsDir(home)}: pip`);
    assert.match(fixFor(runDoctor(home, "win32", computer(home)), SHIMS_UP_TO_DATE), /install --claude/);
    assert.equal(examine("linux"), "not reported", "only Windows uses this folder");
    const pip = path.join(posixShimsDir(home), "pip");
    writeFile(pip, "exec /usr/bin/pip");
    const tampered = "does not reference 'safe-chain' — shim may have been tampered with!";
    assert.equal(examine("win32"), `fail: ${pip} ${tampered}`);
    assert.match(fixFor(runDoctor(home, "win32", computer(home)), SHIMS_UP_TO_DATE), /install --claude/);
    writeFile(pip, "exec safe-chain pip");
    assert.equal(examine("win32"), "not reported");
  });
});

// --- What a shell without the user's profile would run ---

test("npm must resolve to a shim in the shell that agents use", () => {
  withHome((home) => {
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
  withHome((home) => {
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
  withHome((home) => {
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
  withHome((home) => {
    const notStarted: Answer = { status: null, stdout: null };
    for (const platform of PLATFORMS) {
      const report = runDoctor(home, platform, computer(home, { npm: notStarted }));
      assert.match(outcome(report, NPM[platform]), /^warn: npm not found/);
    }
  });
});

test("safe-chain must be on the PATH, or the shims fall back to the real npm", () => {
  withHome((home) => {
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

test("the Windows PATH is searched in order, with quotes and spaces around its entries", () => {
  withHome((home) => {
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

test("Git Bash must find the shims without extension", () => {
  withHome((home) => {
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
  withHome((home) => {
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

test("a home folder with an apostrophe works in Git Bash", () => {
  withHome((parent) => {
    const home = path.join(parent, "O'Brien");
    installSafeChain(home, "win32");
    installGuard(home, "win32", ["claude"]);
    const machine = computer(home);
    assert.match(outcome(runDoctor(home, "win32", machine), GIT_BASH_SHIMS), /^pass/);
    const [, script] = machine.started.find(({ file }) => file === GIT_BASH)!.args;
    assert.ok(script!.includes("O'\\''Brien/.safe-chain/posix-shims:"), script);

    if (process.platform === "win32") return; // no shell here is sure to be installed
    fs.chmodSync(path.join(posixShimsDir(home), "npm"), 0o755);
    const { stdout } = spawnSync("/bin/sh", ["-c", script!], { encoding: "utf8" });
    assert.equal(stdout, `${path.join(posixShimsDir(home), "npm")}\n`);
  });
});

// --- The installed hooks ---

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
    withHome((home) => {
      installGuard(home, platform);
      examineAll(home, platform);
    });
  }
});

test("each agent must answer in its own format", () => {
  withHome((home) => {
    installGuard(home, "linux");
    const otherFormat = { antigravity: DENY.claude, claude: DENY.antigravity, codex: DENY.antigravity };
    const hook = (agent: HarnessKind): Answer => printed(otherFormat[agent]);
    const report = runDoctor(home, "linux", computer(home, { hook }));
    assert.equal(outcome(report, HOOKS), `${HOOKS_FAILED} Antigravity, Claude Code, Codex CLI`);
    assert.equal(detailOf(report, HOOKS), "none", "there are no working hooks to list");
  });
});

test("the Codex hook must deny both a direct npm and a patch of a protected file", () => {
  withHome((home) => {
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
  withHome((home) => {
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

test("settings that cannot be read are a failure, whatever the other agents do", () => {
  withHome((home) => {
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
  withHome((home) => {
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
  withHome((home) => {
    writeFile(getConfigPath("claude", home), JSON.stringify({ disableAllHooks: true }));
    const report = runDoctor(home, "linux", computer(home));
    assert.equal(outcome(report, CLAUDE_SETTINGS), "not reported");
    assert.equal(outcome(report, HOOKS), NO_HOOKS);
    assert.deepEqual(findUncoveredClaudeTools(home), [], "there is no hook that could miss a tool");
  });
});

test("the report says what doctor cannot know about the hooks of each agent", () => {
  withHome((home) => {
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

test("the settings of the agents are named in the report", () => {
  const names: [HarnessKind, string][] = [
    ["antigravity", "Antigravity settings"],
    ["claude", CLAUDE_SETTINGS],
    ["codex", "Codex CLI settings"],
  ];
  for (const [agent, name] of names) {
    withHome((home) => {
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
      withHome((home) => {
        writeFile(getConfigPath(agent, home), content);
        const report = runDoctor(home, "linux", computer(home));
        assert.equal(outcome(report, HOOKS), NO_HOOKS, `${agent}: ${content}`);
        assert.equal(outcome(report, COVERAGE), "not reported", `${agent}: ${content}`);
      });
    }
  }
});

interface HookGroup {
  matcher?: unknown;
  hooks: unknown[];
}

interface ClaudeSettings {
  hooks: { PreToolUse: HookGroup[] };
}

test("our hook is found between the hooks of other programs", () => {
  withHome((home) => {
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
    withHome((home) => {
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
  withHome((home) => {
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

test("every installed command is started, not only the first", () => {
  withHome((home) => {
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

test("odd entries next to our hook do not hide it", () => {
  const oddGroups = [null, 7, "text", {}, { hooks: null }, { hooks: 7 }];
  const oddHooks = [null, 7, "text", {}, { command: null }];
  const groupsFor = (harness: HarnessKind): unknown[] => {
    const command = `"/opt/node" "/opt/safe-chain-guard/dist/cli.js" hook --harness ${harness}`;
    return [...oddGroups, { matcher: "*", hooks: [...oddHooks, { type: "command", command }] }];
  };
  withHome((home) => {
    const claude = { hooks: { PreToolUse: groupsFor("claude") } };
    const antigravity = { "safe-chain-guard": { enabled: true, PreToolUse: groupsFor("antigravity") } };
    writeFile(getConfigPath("claude", home), JSON.stringify(claude));
    writeFile(getConfigPath("antigravity", home), JSON.stringify(antigravity));
    const report = runDoctor(home, "linux", computer(home));
    assert.equal(outcome(report, HOOKS), `${HOOKS_WORK} Antigravity, Claude Code`);
  });
});

test("the matcher of the Claude Code hook must cover every shell tool", () => {
  withHome((home) => {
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

test("the matcher of another program does not cover our hook", () => {
  withHome((home) => {
    installGuard(home, "linux", ["claude"]);
    const file = getConfigPath("claude", home);
    const settings = JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeSettings;
    settings.hooks.PreToolUse[0]!.matcher = "Bash";
    const theirs = { matcher: "PowerShell|Monitor", hooks: [{ command: "my-linter" }, null] };
    const PreToolUse = [...settings.hooks.PreToolUse, theirs, null, { matcher: "Monitor" }];
    fs.writeFileSync(file, JSON.stringify({ hooks: { PreToolUse } }));
    assert.deepEqual(findUncoveredClaudeTools(home), ["PowerShell", "Monitor"]);
  });
});

// --- How hooks are started ---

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

/** Every Windows has PowerShell, but a reduced one may not, and Codex starts its hooks with it. */
function canStartCodexHooks(): boolean {
  if (process.platform !== "win32") return true;
  const system32 = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32");
  return fs.existsSync(path.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"));
}

test("programs are started without a window, and with the environment of doctor", () => {
  withHome((home) => {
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
  withHome((home) => {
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

test("the real CLI denies what doctor sends, and a hook that is gone is noticed", () => {
  const targets = AGENTS.filter((agent) => agent !== "codex" || canStartCodexHooks());
  const labels = canStartCodexHooks() ? "Antigravity, Claude Code, Codex CLI" : "Antigravity, Claude Code";
  withHome((home) => {
    const simulated = computer(home);
    const machine: Machine = {
      ...simulated,
      startProgram: (file, args, options) =>
        (options.input === undefined ? simulated.startProgram : spawnSync)(file, args, options),
    };
    const examine = (): string => outcome(runDoctor(home, process.platform, machine), HOOKS);

    withEnv({ HOME: home, USERPROFILE: home }, () => {
      const realCli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
      installHooks({ targets, homeDir: home, cliPath: realCli });
      assert.equal(examine(), `${HOOKS_WORK} ${labels}`);

      const deletedCli = path.join(home, "safe-chain-guard", "dist", "cli.js");
      installHooks({ targets: ["claude"], homeDir: home, cliPath: deletedCli });
      assert.equal(examine(), `${HOOKS_FAILED} Claude Code`);
    });
  });
});

// --- The text of the report ---

const REPORT: DoctorReport = {
  platform: "linux",
  safeChain: {
    hasBinary: true,
    hasShims: true,
    hasPosixShims: false,
    binDir: "/home/pam/.safe-chain/bin",
    shimsDir: "/home/pam/.safe-chain/shims",
    posixShimsDir: "/home/pam/.safe-chain/posix-shims",
    availableShims: ["npm"],
  },
  checks: [
    { name: "one", status: "pass", summary: "good" },
    { name: "two", status: "warn", summary: "careful", detail: "because" },
    { name: "three", status: "fail", summary: "bad", detail: "why", remediation: "do this" },
  ],
  healthy: false,
};

test("the report in plain text", () => {
  assert.deepEqual(formatDoctorReport(REPORT, { color: false }).split("\n"), [
    "safe-chain-guard doctor (linux)",
    "================================================",
    "[PASS] one: good",
    "[WARN] two: careful",
    "       Detail: because",
    "[FAIL] three: bad",
    "       Detail: why",
    "       Fix:    do this",
    "",
    "Overall: Action required — resolve FAIL checks above (guard fails closed on missing/broken setup).",
  ]);
  const healthy = formatDoctorReport({ ...REPORT, healthy: true }, { color: false }).split("\n");
  const ready = "Overall: Safe Chain binary + shims are ready for safe-chain-guard hybrid enforcement.";
  assert.deepEqual(healthy.slice(-2), ["", ready]);
});

test("the report in color has the same text", () => {
  const ansiCode = (code: number): string => `\x1b[${code}m`;
  const [reset, bold, dim] = [0, 1, 2].map(ansiCode);
  const [red, green, yellow, cyan] = [31, 32, 33, 36].map(ansiCode);
  const colored = formatDoctorReport(REPORT, { color: true });
  const lines = colored.split("\n");
  assert.equal(lines[0], `${bold}${cyan}safe-chain-guard doctor (linux)${reset}`);
  assert.equal(lines[2], `${bold}${green}[PASS]${reset} ${bold}one${reset}: good`);
  assert.equal(lines[3], `${bold}${yellow}[WARN]${reset} ${bold}two${reset}: careful`);
  assert.equal(lines[4], `       ${dim}Detail: because${reset}`);
  assert.equal(lines[5], `${bold}${red}[FAIL]${reset} ${bold}three${reset}: bad`);
  assert.equal(lines[7], `       ${cyan}Fix:${reset}    do this`);
  assert.ok(lines.at(-1)!.startsWith(`${red}Overall: Action required`));
  const healthy = formatDoctorReport({ ...REPORT, healthy: true }, { color: true });
  assert.ok(healthy.includes(`${green}Overall: Safe Chain`));
  assert.equal(stripVTControlCharacters(colored), formatDoctorReport(REPORT, { color: false }));
});

/** Pretend that the output is, or is not, a terminal. */
function withTerminal(isTTY: boolean, run: () => void): void {
  const before = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { value: isTTY, configurable: true });
  try {
    run();
  } finally {
    if (before) Object.defineProperty(process.stdout, "isTTY", before);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  }
}

interface ColorCase {
  color?: boolean;
  NO_COLOR?: string;
  FORCE_COLOR?: string;
  terminal: boolean;
  expected: boolean;
}

test("color follows the option, then NO_COLOR, then FORCE_COLOR, then the terminal", () => {
  const cases: ColorCase[] = [
    { terminal: true, expected: true },
    { terminal: false, expected: false },
    { FORCE_COLOR: "1", terminal: false, expected: true },
    { FORCE_COLOR: "0", terminal: false, expected: false },
    { FORCE_COLOR: "", terminal: false, expected: false },
    { NO_COLOR: "1", FORCE_COLOR: "1", terminal: true, expected: false },
    { NO_COLOR: "", terminal: true, expected: false },
    { color: true, NO_COLOR: "1", terminal: false, expected: true },
    { color: false, FORCE_COLOR: "1", terminal: true, expected: false },
  ];
  for (const example of cases) {
    const { color, NO_COLOR, FORCE_COLOR, terminal, expected } = example;
    withEnv({ NO_COLOR, FORCE_COLOR }, () => {
      withTerminal(terminal, () => {
        const text = color === undefined ? formatDoctorReport(REPORT) : formatDoctorReport(REPORT, { color });
        assert.equal(text.includes("\x1b["), expected, JSON.stringify(example));
      });
    });
  }
});
