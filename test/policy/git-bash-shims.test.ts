import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { evaluateCommand } from "../../src/policy.ts";
import type { PolicyOptions } from "../../src/types.ts";
import { WINDOWS } from "../support/computers.ts";
import { withTempFolder } from "../support/folders.ts";

/** Git Bash on Windows cannot start `npm.cmd`, so it needs shims of its own. */

const GIT_BASH = { ...WINDOWS, shell: "bash" } satisfies PolicyOptions;

test("without shims for Git Bash an install is denied, and with them only those are used", () => {
  const without = { ...GIT_BASH, safeChainInfo: { ...GIT_BASH.safeChainInfo, hasPosixShims: false } };
  const denied = evaluateCommand("npm install express", without);
  assert.equal(denied.action, "deny");
  assert.match(denied.reason, /posix/i);

  const { action, rewrittenCommand = "" } = evaluateCommand("npm install express", GIT_BASH);
  assert.equal(action, "rewrite");
  assert.ok(rewrittenCommand.includes("/.safe-chain/posix-shims:"));
  assert.equal(rewrittenCommand.includes("/.safe-chain/shims:"), false);
});

test("a tool without a shim for Git Bash is denied", () => {
  const safeChainInfo = { ...GIT_BASH.safeChainInfo, posixShims: ["pip"] };
  const { action, reason = "" } = evaluateCommand("npm install x", { ...GIT_BASH, safeChainInfo });
  assert.equal(action, "deny");
  assert.match(reason, /POSIX shim/);
});

test("missing shims are made on the first install", () => {
  withTempFolder((home) => {
    const root = path.join(home, ".safe-chain");
    for (const d of ["bin", "shims"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", "safe-chain.exe"), "");
    fs.writeFileSync(path.join(root, "shims", "npm.cmd"), "");
    const run = (shell?: "bash"): ReturnType<typeof evaluateCommand> =>
      evaluateCommand("npm install x", { platform: "win32", homeDir: home, ...(shell && { shell }) });
    assert.match(run().rewrittenCommand!, /^Remove-Item Function:/); // PowerShell unless told otherwise
    assert.equal(fs.existsSync(path.join(root, "posix-shims")), false);
    assert.match(run("bash").rewrittenCommand!, /posix-shims/);
    assert.equal(fs.existsSync(path.join(root, "posix-shims", "npm")), true);

    fs.rmSync(path.join(root, "posix-shims"), { recursive: true });
    fs.writeFileSync(path.join(root, "posix-shims"), "in the way");
    assert.match(run("bash").reason!, /POSIX shims not found/);
  });
});
