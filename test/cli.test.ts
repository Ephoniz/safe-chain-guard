import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  flagValue,
  parseHarness,
  parseMode,
  parseShell,
  parseTargets,
  positionalArguments,
  UsageError,
} from "../src/cli/arguments.ts";
import { answerPayload } from "../src/cli/hook.ts";
import {
  getConfigPath,
  installHooks,
  isGuardHookCommand,
  modeFromAnswer,
  quotePathArg,
  uninstallHooks,
} from "../src/installer.ts";
import { ALL_PACKAGE_MANAGERS } from "../src/tools.ts";
import type { EnforcementMode, HarnessKind } from "../src/types.ts";

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
const WIN = process.platform === "win32";
const AGENTS: HarnessKind[] = ["antigravity", "claude", "codex"];

/** A home folder with a fake Safe Chain, and the real command line run inside it. */
function withHome(
  run: (
    home: string,
    cli: (args: string[], input?: unknown) => { status: number | null; out: string; err: string },
  ) => void,
): void {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "scg-cli-"));
  try {
    const root = path.join(home, ".safe-chain");
    for (const d of ["bin", "shims"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", WIN ? "safe-chain.exe" : "safe-chain"), "");
    for (const tool of ["npm", "npx"])
      fs.writeFileSync(path.join(root, "shims", WIN ? `${tool}.cmd` : tool), "safe-chain");
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.SAFE_CHAIN_GUARD_MODE;
    delete env.SAFE_CHAIN_GUARD_SHELL;
    run(home, (args, input = "") => {
      const res = spawnSync(process.execPath, [CLI, ...args], {
        env,
        cwd: home,
        input: typeof input === "string" ? input : JSON.stringify(input),
        encoding: "utf8",
        timeout: 60_000,
      });
      return { status: res.status, out: res.stdout, err: res.stderr };
    });
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

const existing = (home: string): HarnessKind[] => AGENTS.filter((a) => fs.existsSync(getConfigPath(a, home)));

test("CLI: install and uninstall touch only the agents asked for", () => {
  withHome((home, cli) => {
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

test("CLI: help, unknown commands and doctor", () => {
  withHome((_home, cli) => {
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
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "scg-empty-"));
  try {
    const res = spawnSync(process.execPath, [CLI, "doctor"], {
      env: { ...process.env, HOME: empty, USERPROFILE: empty },
      encoding: "utf8",
    });
    assert.equal(res.status, 1);
  } finally {
    fs.rmSync(empty, { recursive: true, force: true });
  }
});

test("CLI: check reports the decision and exits with 2 on a denial", () => {
  withHome((_home, cli) => {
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
    const byDefault = WIN ? "powershell" : "bash";
    assert.equal(check("ls", "--shell", "fish").json.shell, byDefault);
    // Only Claude Code uses Bash on Windows, so this also shows that --harness is read
    assert.equal(check("ls", "--harness", "claude").json.shell, "bash");
    assert.equal(check("ls", "--harness", "codex").json.shell, byDefault);

    const nothing = cli(["check"]);
    assert.equal(nothing.status, 1);
    assert.match(nothing.err, /provide a command/);
  });
});

/** Without the environment variables that also choose a mode or a shell. */
function withoutGuardVariables(run: () => void): void {
  const { SAFE_CHAIN_GUARD_MODE, SAFE_CHAIN_GUARD_SHELL } = process.env;
  delete process.env.SAFE_CHAIN_GUARD_MODE;
  delete process.env.SAFE_CHAIN_GUARD_SHELL;
  try {
    run();
  } finally {
    delete process.env.SAFE_CHAIN_GUARD_MODE;
    delete process.env.SAFE_CHAIN_GUARD_SHELL;
    if (SAFE_CHAIN_GUARD_MODE !== undefined) process.env.SAFE_CHAIN_GUARD_MODE = SAFE_CHAIN_GUARD_MODE;
    if (SAFE_CHAIN_GUARD_SHELL !== undefined) process.env.SAFE_CHAIN_GUARD_SHELL = SAFE_CHAIN_GUARD_SHELL;
  }
}

test("arguments: a flag has its value after a space or an equals sign", () => {
  const cases: [string, string | undefined][] = [
    ["--mode safe", "safe"],
    ["--mode=safe", "safe"],
    ["--dry-run --mode safe --json", "safe"],
    ["--mode= --x", ""],
    ["--mode", undefined],
    ["--mode --json", undefined],
    ["--mode --mode=safe", "safe"],
    ["--modes safe", undefined],
    ["npm install x", undefined],
    ["", undefined],
  ];
  for (const [line, value] of cases) assert.equal(flagValue(line.split(" "), "--mode"), value, line);
});

test("arguments: modes, agents and shells", () => {
  withoutGuardVariables(() => {
    const modes = { "": "hybrid", safe: "safe", STRICT: "strict", hybrid: "hybrid", saef: "hybrid" };
    for (const [name, mode] of Object.entries(modes)) assert.equal(parseMode([`--mode=${name}`]), mode, name);
    process.env.SAFE_CHAIN_GUARD_MODE = "Strict";
    assert.equal(parseMode([]), "strict");
    assert.equal(parseMode(["--mode", "safe"]), "safe", "the flag comes before the variable");

    for (const agent of [...AGENTS, "Claude"]) {
      assert.equal(parseHarness(["--harness", agent]), agent.toLowerCase());
    }
    assert.equal(parseHarness(["--harness", "other"]), undefined);
    assert.equal(parseHarness([]), undefined);

    const shells = { powershell: "powershell", PWSH: "powershell", bash: "bash", sh: "bash", posix: "bash" };
    for (const [name, shell] of Object.entries(shells)) assert.equal(parseShell(["--shell", name]), shell);
    assert.equal(parseShell(["--shell", "fish"]), undefined);
    assert.equal(parseShell([]), undefined);
    process.env.SAFE_CHAIN_GUARD_SHELL = "pwsh";
    assert.equal(parseShell([]), "powershell");
  });
});

test("arguments: the agents to install for, and the command to check", () => {
  assert.deepEqual(parseTargets(["--all"]), AGENTS);
  assert.deepEqual(parseTargets(["--codex", "--dry-run", "--antigravity"]), ["antigravity", "codex"]);
  assert.throws(() => parseTargets(["--dry-run"]), UsageError);

  const words = "--mode safe npm install -g x --harness claude --verbose --shell bash y".split(" ");
  assert.deepEqual(positionalArguments(words), ["npm", "install", "-g", "x", "y"]);
  assert.deepEqual(positionalArguments(["ls", "--mode"]), ["ls"]);
});

test("a hook answers each kind of tool call", () => {
  withoutGuardVariables(() => {
    const answer = (payload: object, ...args: string[]): string =>
      JSON.stringify(answerPayload(JSON.stringify(payload), args, "/opt/guard"));
    const run = (command: string): object => ({ tool_name: "Bash", tool_input: { command } });
    assert.equal(answer(run("ls")), "null");
    assert.match(answer(run("/usr/bin/npm install x")), /"permissionDecision":"deny"/);

    const edit = (file_path: string, command?: string): object => ({
      tool_name: "Odd",
      tool_input: { file_path, command },
    });
    assert.equal(answer(edit("a.ts")), "null");
    assert.match(answer(edit("/opt/guard/dist/cli.js")), /"deny".*Blocked write/);
    assert.match(answer(edit("/opt/guard/dist/cli.js", "ls")), /"deny".*Blocked write/);
    assert.equal(answer(edit("a.ts", "ls")), "null");
    assert.match(answer(edit("a.ts", "/usr/bin/npm install x")), /"deny"/);

    const patch = (command: string): object => ({ tool_name: "apply_patch", tool_input: { command } });
    assert.match(answer(patch("nonsense")), /"deny".*could not read any file path from this patch/);
    assert.equal(answer(patch("*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch")), "null");

    const batch = (...commands: string[]): string =>
      answer(
        {
          toolCall: {
            name: "mcp_agy-fast_fast_run_checks",
            args: { commands: commands.map((command) => ({ command })) },
          },
        },
        ...["--harness", "antigravity", "--shell", "bash"],
      );
    assert.equal(batch("ls", "git status"), "null");
    assert.match(batch("ls", "/usr/bin/npm install x"), /"decision":"deny".*Direct package manager path/);
    assert.match(batch("/usr/bin/npm install x"), /"decision":"deny"/);
  });
});

test("a payload that cannot be read is denied when it names any package manager", () => {
  const answer = (payload: string): string => JSON.stringify(answerPayload(payload, [], "/opt/guard"));
  for (const name of [...ALL_PACKAGE_MANAGERS, "pip312", "safe-chain", "NPM"]) {
    assert.match(answer(`{broken "${name} install x"`), /"deny".*malformed/, name);
  }
  for (const text of ["{broken", "{broken pipeline", "{broken npmrc"]) {
    assert.equal(answer(text), "null", text);
  }
});

test("CLI: every kind of hook payload gets the right answer", () => {
  withHome((_home, cli) => {
    const hook = (payload: unknown, ...args: string[]): string => {
      const res = cli(["hook", ...args], payload);
      assert.equal(res.status, 0);
      return res.out;
    };
    const batch = (commands: unknown[]): string =>
      hook(
        { toolCall: { name: "mcp_agy-fast_fast_run_checks", args: { commands } } },
        "--harness",
        "antigravity",
        "--shell",
        "bash",
      );
    assert.equal(batch([{ command: "npm test" }, { command: "ls" }]), "");
    assert.match(
      batch([{ command: "npm test" }, { command: "npm install x" }]),
      /"deny".*inside batch.*run_command/,
    );
    assert.match(batch([{ command: "npm install x" }]), /"deny".*inside batch/); // one command, still a batch
    assert.match(
      batch([{ command: "ls" }, { command: "/usr/bin/npm install x" }]),
      /"deny".*Direct package manager path/,
    );

    // A tool with both a file and a command: neither may hide the other
    const both = (file: string, command: string): string =>
      hook({ tool_name: "Odd", tool_input: { file_path: file, command } }, "--harness", "claude");
    assert.match(both("~/.safe-chain/x", "ls"), /"deny".*protected/);
    assert.match(both("a.ts", "/usr/bin/npm install x"), /"deny".*Direct/);
    assert.equal(both("a.ts", "ls"), "");
    assert.equal(hook({ tool_name: "Write", tool_input: { file_path: "a.ts" } }, "--harness", "claude"), "");
    assert.equal(hook({ tool_name: "Read", tool_input: {} }, "--harness", "claude"), "");

    assert.equal(hook("", "--harness", "claude"), "");
    assert.equal(hook("{broken", "--harness", "claude"), "");
    assert.match(hook("{broken npm", "--harness", "codex"), /"permissionDecision":"deny".*malformed/);
    assert.match(hook("{broken npm", "--harness", "antigravity"), /^\{"decision":"deny"/);
    // An error inside the guard is a denial
    const deep = `npm install "${"${".repeat(45_000)}`;
    assert.match(hook({ tool_name: "Bash", tool_input: { command: deep } }, "--harness", "claude"), /"deny"/);

    const install = { tool_name: "Bash", tool_input: { command: "npm install x" } };
    assert.match(hook(install, "--harness", "codex", "--shell", "powershell"), /"allow"/);
    assert.match(hook(install, "--harness=claude", "--shell", "powershell"), /"ask"/);
    assert.match(
      hook(install, "--harness", "claude", "--shell", "powershell", "--mode", "strict"),
      /"deny".*Strict mode/,
    );
  });
});

test("installer: other settings survive, and broken files are not overwritten", () => {
  withHome((home) => {
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    const file = getConfigPath("claude", home);
    const install = (extra: object = {}) =>
      installHooks({ targets: ["claude"], cliPath, homeDir: home, ...extra });
    fs.mkdirSync(path.dirname(file), { recursive: true });

    for (const broken of ["[]", "null", "7", '"text"', "{oops"]) {
      fs.writeFileSync(file, broken);
      assert.throws(() => install(), broken);
      assert.equal(fs.readFileSync(file, "utf8"), broken);
    }
    fs.writeFileSync(file, " \n");
    install();

    const mine = { matcher: "Bash", hooks: [{ type: "command", command: "mine" }] };
    const odd = [null, 7, {}, { hooks: 7 }, { hooks: [null, 7, {}] }];
    const before = {
      env: { A: "1" },
      note: "run dist/cli.js hook --harness claude --mode strict",
      hooks: { PreToolUse: [mine, ...odd], Stop: [mine] },
    };
    const text = JSON.stringify(before);
    fs.writeFileSync(file, text);
    const dry = install({ dryRun: true });
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.match(dry[0]!.message, /^\[dry-run\] Would write Claude Code/);

    const done = install();
    assert.equal(done.length, 1);
    assert.deepEqual([done[0]!.changed, done[0]!.dryRun], [true, false]);
    assert.match(done[0]!.message, /^Installed Claude Code .*\(hybrid mode\)/); // `note` is not a hook
    assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), text);
    const after = JSON.parse(fs.readFileSync(file, "utf8")) as typeof before;
    assert.deepEqual([after.env, after.note, after.hooks.Stop], [before.env, before.note, before.hooks.Stop]);
    assert.deepEqual(after.hooks.PreToolUse.slice(0, -2), before.hooks.PreToolUse);
    assert.equal(after.hooks.PreToolUse.length, before.hooks.PreToolUse.length + 2);

    const wouldRemove = uninstallHooks(["claude"], home, true);
    assert.match(wouldRemove[0]!.message, /^\[dry-run\] Would remove claude/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), after);
    assert.match(uninstallHooks(["claude"], home)[0]!.message, /^Removed claude/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), before);
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["settings.json", "settings.json.bak"]);
  });
});

test("installer: each agent gets its own hooks, and uninstalling twice is harmless", () => {
  withHome((home) => {
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    for (const agent of AGENTS) {
      const missing = uninstallHooks([agent], home);
      assert.deepEqual([missing.length, missing[0]!.changed], [1, false]);
      assert.match(missing[0]!.message, /does not exist/);
      assert.equal(fs.existsSync(getConfigPath(agent, home)), false);
    }
    const results = installHooks({ targets: AGENTS, cliPath, homeDir: home, platform: "linux" });
    assert.deepEqual(
      results.map((r) => r.harness),
      AGENTS,
    );
    assert.match(results[0]!.message, /^Installed Antigravity/);
    assert.doesNotMatch(results[1]!.message, /\/hooks/);
    assert.match(results[2]!.message, /^Installed Codex CLI .*approve them/);

    type Group = { matcher: string; hooks: Array<{ onFailure?: string }> };
    const groups = (agent: HarnessKind): Group[] =>
      (JSON.parse(fs.readFileSync(getConfigPath(agent, home), "utf8")) as { hooks: { PreToolUse: Group[] } })
        .hooks.PreToolUse;
    assert.deepEqual(
      groups("claude").map((g) => g.matcher),
      ["Bash|PowerShell|Monitor", "Write|Edit|MultiEdit|NotebookEdit"],
    );
    assert.deepEqual(
      groups("claude").map((g) => g.hooks[0]!.onFailure),
      ["block", "block"],
    );
    assert.deepEqual(
      groups("codex").map((g) => g.matcher),
      ["Bash", "apply_patch"],
    );
    assert.deepEqual(
      groups("codex").map((g) => g.hooks[0]!.onFailure),
      [undefined, undefined],
    ); // Codex rejects unknown fields

    const agy = getConfigPath("antigravity", home);
    const text = fs.readFileSync(agy, "utf8");
    assert.match(uninstallHooks(["antigravity"], home, true)[0]!.message, /Would remove/);
    installHooks({
      targets: ["antigravity"],
      cliPath: "/other/safe-chain-guard/cli.js",
      homeDir: home,
      dryRun: true,
    });
    assert.equal(fs.readFileSync(agy, "utf8"), text);
    for (const agent of AGENTS) {
      const removed = uninstallHooks([agent], home)[0]!;
      assert.equal(removed.changed, true);
      assert.match(removed.message, /^Removed (?:Antigravity|claude|codex) hook from /);
      const again = uninstallHooks([agent], home);
      assert.deepEqual([again.length, again[0]!.changed], [1, false]);
      assert.match(again[0]!.message, /^Skipped/);
    }
    for (const content of [
      "{}",
      '{"hooks":[]}',
      '{"hooks":null}',
      '{"hooks":{}}',
      '{"hooks":{"PreToolUse":7}}',
    ]) {
      fs.writeFileSync(getConfigPath("codex", home), content);
      assert.match(uninstallHooks(["codex"], home)[0]!.message, /no PreToolUse hooks/);
      assert.equal(fs.readFileSync(getConfigPath("codex", home), "utf8"), content);
    }
  });
});

test("installer: only our own hooks decide which mode is installed now", () => {
  withHome((home) => {
    const file = getConfigPath("claude", home);
    const theirs = { hooks: [{ type: "command", command: "my-linter --mode strict" }] };
    const note = "safe-chain-guard hook --mode strict";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ note, hooks: { PreToolUse: [theirs] } }));
    const install = (mode?: EnforcementMode): string =>
      installHooks({ targets: ["claude"], cliPath: "/x/dist/cli.js", homeDir: home, mode })[0]!.message;
    assert.match(install(), /\(hybrid mode\)/);
    install("safe");
    assert.match(install(), /\(safe mode\)/);
  });
});

test("installer: Git Bash shims are made on Windows, for Claude Code only", () => {
  withHome((home) => {
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    const root = path.join(home, ".safe-chain");
    const posix = path.join(root, "posix-shims");
    const install = (platform: NodeJS.Platform, target: HarnessKind, dryRun = false): string =>
      installHooks({ targets: [target], cliPath, homeDir: home, platform, dryRun, nodeExecPath: "/node" })[0]!
        .message;
    fs.writeFileSync(path.join(root, "bin", "safe-chain.exe"), "");

    assert.doesNotMatch(install("linux", "claude"), /POSIX/);
    assert.doesNotMatch(install("win32", "codex"), /POSIX/);
    assert.match(install("win32", "claude", true), /would generate POSIX shims/);
    assert.equal(fs.existsSync(posix), false);
    assert.match(install("win32", "claude"), /\+ generated POSIX shims/);
    assert.equal(fs.existsSync(path.join(posix, "npm")), true);

    fs.rmSync(posix, { recursive: true });
    fs.writeFileSync(posix, "in the way");
    assert.doesNotMatch(install("win32", "claude"), /POSIX/);
    fs.rmSync(root, { recursive: true });
    assert.doesNotMatch(install("win32", "claude"), /POSIX/);
  });
});

test("installer: the answer to the question picks the mode", () => {
  const answers = {
    "": undefined,
    " ": undefined,
    "1": "hybrid",
    " 2 ": "safe",
    "3": "unknown",
    y: "unknown",
    "12": "unknown",
    toString: "unknown",
  };
  for (const [answer, mode] of Object.entries(answers)) assert.equal(modeFromAnswer(answer), mode, answer);
});

test("installer: a settings file keeps its permissions", { skip: WIN }, () => {
  withHome((home) => {
    const file = getConfigPath("claude", home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    fs.chmodSync(file, 0o664);
    installHooks({ targets: ["claude"], cliPath: "/x/safe-chain-guard/cli.js", homeDir: home });
    assert.equal(fs.statSync(file).mode & 0o777, 0o664);
  });
});

test("installer: paths that a shell would expand are refused", () => {
  assert.equal(quotePathArg("/a b/c"), '"/a b/c"');
  for (const bad of ["/a$b", "/a`b", "/a%b", "/a\nb", "/a\rb"])
    assert.throws(() => quotePathArg(bad), /Unsafe/);
  for (const [command, ours] of [
    ['"node" "/x/safe-chain-guard/dist/cli.js" hook', true],
    ['"node" "/x/dist/cli.js" hook --harness codex', true],
    ['"node" "/x/dist/cli.js" hook --harness other', false],
    ["node other.js", false],
    [undefined, false],
    [7, false],
  ] as const) {
    assert.equal(isGuardHookCommand(command), ours, String(command));
  }
});
