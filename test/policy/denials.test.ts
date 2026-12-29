import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommand } from "../../src/policy.ts";
import type { PolicyDecision, PolicyOptions, SafeChainInstallInfo } from "../../src/types.ts";
import { LINUX, safeChainIn, WINDOWS } from "../support/computers.ts";

/** The reasons to stop a command, as the agent and the user read them. */

test("the reason names the bypass, or the attempt to switch Safe Chain off", () => {
  for (const [command, reason] of [
    ["/usr/bin/npm install safe-chain-test", /bypass/i],
    ["safe-chain uninstall", /disable Aikido Safe Chain/i],
  ] as const) {
    const decision = evaluateCommand(command, LINUX);
    assert.equal(decision.action, "deny");
    assert.match(decision.reason, reason);
  }
});

test("without the program or the shims of Safe Chain an install is denied", () => {
  const install = (missing: Partial<SafeChainInstallInfo>): PolicyDecision =>
    evaluateCommand("npm install express", {
      ...LINUX,
      safeChainInfo: { ...LINUX.safeChainInfo, ...missing },
    });
  const withoutProgram = install({ hasBinary: false });
  assert.equal(withoutProgram.action, "deny");
  assert.match(withoutProgram.reason, /binary/i);
  const withoutShims = install({ hasShims: false, availableShims: [] });
  assert.equal(withoutShims.action, "deny");
  assert.match(withoutShims.reason, /shims/i);
});

/** Safe Chain in a short folder, with fewer tools for Git Bash than for PowerShell. */
const SAFE_CHAIN = { ...safeChainIn("C:\\sc"), availableShims: ["npm", "npx"], posixShims: ["npm"] };

test("the reason says what is missing", () => {
  const reason = (
    info: Partial<SafeChainInstallInfo>,
    mode: "hybrid" | "strict" = "hybrid",
    shell: "bash" | "powershell" = "powershell",
  ): string =>
    evaluateCommand("npm install x", {
      platform: "win32",
      shell,
      mode,
      envPath: "C:\\x",
      safeChainInfo: { ...SAFE_CHAIN, ...info },
    }).reason ?? "";
  assert.match(reason({ hasBinary: false }), /binary \(C:\\sc\\bin\) not found/);
  assert.match(reason({ hasShims: false }), /Chain shims \(C:\\sc\\shims\) not found/);
  assert.match(reason({ hasBinary: false, hasShims: false }), /binary .* and shims /);
  assert.match(reason({}, "strict"), /Prepend 'C:\\sc\\shims'/);
  assert.match(reason({}, "strict", "bash"), /Prepend 'C:\\sc\\posix-shims'/);
  assert.match(reason({ hasPosixShims: false }, "hybrid", "bash"), /POSIX shims not found/);

  const strict = (envPath: string, mode: "hybrid" | "strict"): string =>
    evaluateCommand("npm install x", {
      platform: "win32",
      shell: "powershell",
      mode,
      envPath,
      safeChainInfo: SAFE_CHAIN,
    }).action;
  assert.equal(strict("C:\\sc\\shims;C:\\sc\\bin", "strict"), "allow");
  assert.equal(strict("C:\\x;C:\\sc\\bin", "strict"), "deny");
  assert.equal(strict("C:\\sc\\shims;C:\\sc\\bin", "hybrid"), "rewrite"); // hybrid never trusts PATH
});

test("a program without a shim is denied, and python -m pip needs the shim of python", () => {
  const safeChainInfo = {
    ...WINDOWS.safeChainInfo,
    availableShims: ["npm", "npx", "pip", "pip3", "python", "python3"],
  };
  const computer: PolicyOptions = { ...WINDOWS, safeChainInfo };
  for (const command of [
    "py -m pip install evil-pkg",
    "pip3.12 install evil-pkg",
    "python3.12 -m pip install evil-pkg",
    "corepack pnpm@9 add evil-pkg",
    "bun add evil-pkg",
  ]) {
    const { action, reason = "" } = evaluateCommand(command, computer);
    assert.equal(action, "deny", command);
    assert.match(reason, /no shim/i, command);
  }

  // The PowerShell function to remove is the one of the program that is started
  const { action, rewrittenCommand = "" } = evaluateCommand("python -m pip install requests", computer);
  assert.equal(action, "rewrite");
  assert.ok(rewrittenCommand.includes("Function:\\python"));
  assert.equal(rewrittenCommand.includes("Function:\\pip"), false);
});

test("a compound command is denied by the policy itself, not only by the hook", () => {
  for (const command of [
    "npm ci && npm test",
    "npm install x; ./run.sh",
    ". venv/bin/activate && pip install x && pytest",
  ])
    assert.match(evaluateCommand(command, LINUX).reason ?? "", /Blocked compound command/, command);
  for (const command of [
    "cd web && npm ci",
    "npm ci && npx x",
    "npm ci | tail -5",
    ". v/bin/activate && pip install x",
  ])
    assert.equal(evaluateCommand(command, LINUX).action, "rewrite", command);
  // Strict mode names the real problem first
  const strict = evaluateCommand("npm ci && npm test", { ...LINUX, mode: "strict", envPath: "/usr/bin" });
  assert.match(strict.reason ?? "", /Strict mode/);
});
