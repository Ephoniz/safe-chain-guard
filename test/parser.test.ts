import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCommand, normalizeExecutableName } from "../src/parser.ts";

test("normalizeExecutableName handles POSIX, Windows paths, extensions, and alias escapes", () => {
  assert.equal(normalizeExecutableName("npm"), "npm");
  assert.equal(normalizeExecutableName("\\npm"), "npm");
  assert.equal(normalizeExecutableName("/usr/local/bin/npm"), "npm");
  assert.equal(normalizeExecutableName("C:\\Program Files\\nodejs\\npm.cmd"), "npm");
  assert.equal(normalizeExecutableName("C:\\Program Files\\nodejs\\npm.ps1"), "npm");
  assert.equal(normalizeExecutableName("PIP3.EXE"), "pip3");
});

test("zero false positives on quoted text, git commits, grep, and read-only npm commands", () => {
  const safeCommands = [
    'git commit -m "fix npm install safe-chain-test"',
    'echo "run pip install requests && yarn add lodash"',
    'rg "npm install" README.md',
    "npm test",
    "npm run build",
    "npm --version",
    "npm init -y",
    "npm init --yes",
    "pip list",
    "pip --help",
    "yarn test",
    "uv --version",
    "python app.py",
    "safe-chain npm install express",
  ];

  for (const cmd of safeCommands) {
    const res = analyzeCommand(cmd);
    assert.equal(res.invocations.length, 0, `Expected 0 invocations for: ${cmd}`);
    assert.equal(res.tamperingReasons.length, 0, `Expected 0 tampering for: ${cmd}`);
  }
});

test("detects standard Node and Python package installs across chained commands", () => {
  const res1 = analyzeCommand("cd app && npm i express && npm test");
  assert.equal(res1.invocations.length, 1);
  assert.equal(res1.invocations[0]!.tool, "npm");
  assert.equal(res1.invocations[0]!.subcommand, "i");
  assert.equal(res1.invocations[0]!.isExplicitBypass, false);

  const res2 = analyzeCommand("FOO=1 pnpm dlx create-vite@latest; uv pip install fastapi");
  assert.equal(res2.invocations.length, 2);
  assert.equal(res2.invocations[0]!.tool, "pnpm");
  assert.equal(res2.invocations[0]!.subcommand, "dlx");
  assert.equal(res2.invocations[1]!.tool, "uv");
  assert.equal(res2.invocations[1]!.subcommand, "pip install");

  const res3 = analyzeCommand("python3 -m pip install -r requirements.txt");
  assert.equal(res3.invocations.length, 1);
  assert.equal(res3.invocations[0]!.tool, "pip");
  assert.equal(res3.invocations[0]!.subcommand, "install");

  const res4 = analyzeCommand("npx safe-chain-test");
  assert.equal(res4.invocations.length, 1);
  assert.equal(res4.invocations[0]!.tool, "npx");
  assert.equal(res4.invocations[0]!.subcommand, "exec");

  const res5 = analyzeCommand("yarn");
  assert.equal(res5.invocations.length, 1);
  assert.equal(res5.invocations[0]!.tool, "yarn");
  assert.equal(res5.invocations[0]!.subcommand, "install");

  const res6 = analyzeCommand("npm init vite@latest my-app");
  assert.equal(res6.invocations.length, 1);
  assert.equal(res6.invocations[0]!.tool, "npm");
  assert.equal(res6.invocations[0]!.subcommand, "init");
});

test("unwraps nested non-interactive shell invocations (-NoProfile, cmd /c, bash -c)", () => {
  const pwsh = analyzeCommand('powershell -NoProfile -Command "npm install safe-chain-test"');
  assert.equal(pwsh.invocations.length, 1);
  assert.equal(pwsh.invocations[0]!.tool, "npm");
  assert.equal(pwsh.invocations[0]!.subcommand, "install");

  const cmd = analyzeCommand('cmd /c "pip install requests"');
  assert.equal(cmd.invocations.length, 1);
  assert.equal(cmd.invocations[0]!.tool, "pip");

  const bash = analyzeCommand("bash -lc 'pnpm add zod'");
  assert.equal(bash.invocations.length, 1);
  assert.equal(bash.invocations[0]!.tool, "pnpm");
});

test("flags explicit bypass vectors (absolute paths, Windows extensions, alias escapes)", () => {
  const bypasses = [
    '"C:\\Program Files\\nodejs\\npm.cmd" install lodash',
    '& "C:\\Program Files\\nodejs\\npm.ps1" i lodash',
    "/usr/bin/npm install lodash",
    "/opt/homebrew/bin/pip3 install requests",
    "npm.ps1 install express",
    "\\npm install express",
    "command npm install express",
    "command -p pip install requests",
    "/usr/bin/python3 -m pip install requests",
  ];

  for (const cmd of bypasses) {
    const res = analyzeCommand(cmd);
    assert.equal(res.invocations.length, 1, `Expected 1 invocation for: ${cmd}`);
    assert.equal(res.invocations[0]!.isExplicitBypass, true, `Expected explicit bypass for: ${cmd}`);
  }
});

test("does not flag safe-chain owned shim paths as bypasses", () => {
  const res = analyzeCommand('"C:\\Users\\Maruan\\.safe-chain\\shims\\npm.cmd" install express');
  assert.equal(res.invocations.length, 1);
  assert.equal(res.invocations[0]!.isExplicitBypass, false);
});

test("handles global flags with separate values before subcommands (--prefix, -C, --cwd, --directory)", () => {
  const cases = [
    ["npm --prefix d:\\aikido-lab\\safe-chain-check install safe-chain-test", "npm", "install"],
    ["pnpm -C ./app add express", "pnpm", "add"],
    ["yarn --cwd ./frontend add vue", "yarn", "add"],
    ["uv --directory ./backend pip install fastapi", "uv", "pip install"],
    ["poetry -C ./svc add httpx", "poetry", "add"],
    ["pip --cache-dir /tmp/pip install requests", "pip", "install"],
  ] as const;

  for (const [cmd, expectedTool, expectedSub] of cases) {
    const res = analyzeCommand(cmd);
    assert.equal(res.invocations.length, 1, `Expected 1 invocation for: ${cmd}`);
    assert.equal(res.invocations[0]!.tool, expectedTool);
    assert.equal(res.invocations[0]!.subcommand, expectedSub);
  }
});

test("handles subshells and eval/iex wrappers", () => {
  const s1 = analyzeCommand("(cd app && npm install express)");
  assert.equal(s1.invocations.length, 1);
  assert.equal(s1.invocations[0]!.tool, "npm");

  const s2 = analyzeCommand('iex "npm install safe-chain-test"');
  assert.equal(s2.invocations.length, 1);
  assert.equal(s2.invocations[0]!.tool, "npm");

  const s3 = analyzeCommand('eval "/usr/bin/npm install evil"');
  assert.equal(s3.invocations.length, 1);
  assert.equal(s3.invocations[0]!.isExplicitBypass, true);
});

test("detects tampering attempts against Safe Chain", () => {
  const tamperCmds = [
    "safe-chain uninstall",
    "rm -rf ~/.safe-chain",
    "Remove-Item -Recurse -Force $env:USERPROFILE\\.safe-chain",
    "Remove-Item Function:\\npm",
    "unalias npm",
    "unset -f pip",
  ];

  for (const cmd of tamperCmds) {
    const res = analyzeCommand(cmd);
    assert.ok(res.tamperingReasons.length > 0, `Expected tampering detection for: ${cmd}`);
  }
});
