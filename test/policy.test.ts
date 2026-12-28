import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommand, toPosixPath } from "../src/policy.ts";
import type { SafeChainInstallInfo } from "../src/types.ts";

const READY_WIN_INFO: SafeChainInstallInfo = {
  hasBinary: true,
  hasShims: true,
  binDir: "C:\\Users\\Dwight\\.safe-chain\\bin",
  shimsDir: "C:\\Users\\Dwight\\.safe-chain\\shims",
  posixShimsDir: "C:\\Users\\Dwight\\.safe-chain\\posix-shims",
  hasPosixShims: true,
  binaryPath: "C:\\Users\\Dwight\\.safe-chain\\bin\\safe-chain.exe",
  availableShims: ["npm", "npx", "pip", "pip3", "pnpm", "python", "python3", "uv", "yarn"],
};

const READY_POSIX_INFO: SafeChainInstallInfo = {
  hasBinary: true,
  hasShims: true,
  binDir: "/home/dwight/.safe-chain/bin",
  shimsDir: "/home/dwight/.safe-chain/shims",
  posixShimsDir: "/home/dwight/.safe-chain/posix-shims",
  hasPosixShims: false,
  binaryPath: "/home/dwight/.safe-chain/bin/safe-chain",
  availableShims: ["npm", "npx", "pip", "pip3", "pnpm", "python", "python3", "uv", "yarn"],
};

test("toPosixPath converts Windows drive paths for Git Bash", () => {
  assert.equal(toPosixPath("C:\\Users\\Dwight\\.safe-chain\\shims"), "/c/Users/Dwight/.safe-chain/shims");
  assert.equal(toPosixPath("/home/dwight/.safe-chain/bin"), "/home/dwight/.safe-chain/bin");
});

test("hybrid mode rewrites PowerShell installs to prepend BOTH shims and bin", () => {
  const decision = evaluateCommand("npm install dunder-mifflin-ui", {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: READY_WIN_INFO,
  });

  assert.equal(decision.action, "rewrite");
  assert.ok(decision.rewrittenCommand);
  assert.ok(decision.rewrittenCommand.includes("Remove-Item Function:\\npm -ErrorAction SilentlyContinue;"));
  assert.ok(
    decision.rewrittenCommand.includes(
      "C:\\Users\\Dwight\\.safe-chain\\shims;C:\\Users\\Dwight\\.safe-chain\\bin;",
    ),
  );
  assert.ok(decision.rewrittenCommand.endsWith("npm install dunder-mifflin-ui"));
});

test("hybrid mode rewrites Bash installs using posix-shims on Windows Git Bash (B2)", () => {
  const decision = evaluateCommand("pip install wuphf-notify", {
    mode: "hybrid",
    platform: "win32",
    shell: "bash",
    safeChainInfo: READY_WIN_INFO,
  });

  assert.equal(decision.action, "rewrite");
  assert.equal(
    decision.rewrittenCommand,
    `unset -f pip 2>/dev/null || true; export PATH='/c/Users/Dwight/.safe-chain/posix-shims:/c/Users/Dwight/.safe-chain/bin':"$PATH" && pip install wuphf-notify`,
  );
});

test("hybrid mode is idempotent when shims and bin are already prepended", () => {
  const alreadyWrapped =
    'Remove-Item Function:\\npm -ErrorAction SilentlyContinue; $env:PATH = "C:\\Users\\Dwight\\.safe-chain\\shims;C:\\Users\\Dwight\\.safe-chain\\bin;" + $env:PATH; npm install dunder-mifflin-ui';
  const decision = evaluateCommand(alreadyWrapped, {
    mode: "hybrid",
    platform: "win32",
    shell: "powershell",
    safeChainInfo: READY_WIN_INFO,
  });
  assert.equal(decision.action, "allow");
});

test("hybrid mode hard-blocks explicit bypasses and tampering", () => {
  const d1 = evaluateCommand("/usr/bin/npm install safe-chain-test", {
    mode: "hybrid",
    platform: "linux",
    shell: "bash",
    safeChainInfo: READY_POSIX_INFO,
  });
  assert.equal(d1.action, "deny");
  assert.match(d1.reason ?? "", /bypass/i);

  const d2 = evaluateCommand("safe-chain uninstall", {
    mode: "hybrid",
    platform: "linux",
    shell: "bash",
    safeChainInfo: READY_POSIX_INFO,
  });
  assert.equal(d2.action, "deny");
  assert.match(d2.reason ?? "", /disable Aikido Safe Chain/i);
});

test("fails closed when Safe Chain binary or shims are missing", () => {
  const missingBin: SafeChainInstallInfo = { ...READY_WIN_INFO, hasBinary: false, binaryPath: undefined };
  const d1 = evaluateCommand("npm install express", {
    mode: "hybrid",
    safeChainInfo: missingBin,
  });
  assert.equal(d1.action, "deny");
  assert.match(d1.reason ?? "", /binary/i);

  const missingShims: SafeChainInstallInfo = { ...READY_WIN_INFO, hasShims: false, availableShims: [] };
  const d2 = evaluateCommand("npm install express", {
    mode: "hybrid",
    safeChainInfo: missingShims,
  });
  assert.equal(d2.action, "deny");
  assert.match(d2.reason ?? "", /shims/i);
});

test("strict mode blocks unprotected installs instead of rewriting", () => {
  const d1 = evaluateCommand("npm install express", {
    mode: "strict",
    platform: "linux",
    shell: "bash",
    safeChainInfo: READY_POSIX_INFO,
    pathAlreadyProtected: false,
  });
  assert.equal(d1.action, "deny");
  assert.match(d1.reason ?? "", /Strict mode/i);

  const d2 = evaluateCommand("npm install express", {
    mode: "strict",
    platform: "linux",
    shell: "bash",
    safeChainInfo: READY_POSIX_INFO,
    pathAlreadyProtected: true,
  });
  assert.equal(d2.action, "allow");
});
