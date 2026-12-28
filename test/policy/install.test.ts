import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { safeChainRootOf, shimsFor } from "../../src/policy/install.ts";
import { detectSafeChainInstall, ensurePosixShims } from "../../src/policy.ts";
import type { SafeChainInstallInfo } from "../../src/types.ts";
import { LINUX } from "../support/computers.ts";
import { withTempFolder } from "../support/folders.ts";

/** Finding Safe Chain on disk, and the folder of shims that each shell needs. */

test("Safe Chain is found on disk, and its shims for Git Bash are made and repaired", () => {
  withTempFolder((home) => {
    const root = path.join(home, ".safe-chain");
    const empty = detectSafeChainInstall(home, "linux");
    assert.deepEqual(
      [empty.hasBinary, empty.hasShims, empty.hasPosixShims, empty.availableShims],
      [false, false, false, []],
    );
    assert.equal(ensurePosixShims(empty), false);
    assert.equal(fs.existsSync(root), false);

    for (const d of ["bin", "shims"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", "safe-chain.exe"), "");
    assert.equal(detectSafeChainInstall(home, "linux").hasBinary, false);
    assert.equal(detectSafeChainInstall(home, "win32").hasBinary, true);
    assert.equal(ensurePosixShims(detectSafeChainInstall(home, "win32")), false); // no shims yet

    for (const f of ["npm.cmd", "NPX.ps1", "pip", "weird name.cmd", ".cmd"])
      fs.writeFileSync(path.join(root, "shims", f), "");
    const info = detectSafeChainInstall(home, "win32");
    assert.deepEqual(info.availableShims, ["npm", "npx", "pip", "weird name"]);
    assert.equal(info.hasPosixShims, false);

    assert.equal(ensurePosixShims(info), true);
    const posix = path.join(root, "posix-shims");
    assert.deepEqual(fs.readdirSync(posix).sort(), ["npm", "npx", "pip"]); // nothing that needs quoting
    const script = fs.readFileSync(path.join(posix, "npm"), "utf8");
    assert.match(script, /^#!\/usr\/bin\/env sh\n[\s\S]*unset PKG_EXECPATH\nexec safe-chain npm "\$@"\n$/);
    assert.deepEqual([...(detectSafeChainInstall(home, "win32").posixShims ?? [])].sort(), [
      "npm",
      "npx",
      "pip",
    ]);

    // A changed shim is repaired, a good one is left alone
    fs.writeFileSync(path.join(posix, "npm"), "tampered");
    const old = new Date(2020, 1, 1);
    fs.utimesSync(path.join(posix, "pip"), old, old);
    assert.equal(ensurePosixShims(info), true);
    assert.equal(fs.readFileSync(path.join(posix, "npm"), "utf8"), script);
    assert.equal(fs.statSync(path.join(posix, "pip")).mtime.getFullYear(), 2020);

    fs.rmSync(posix, { recursive: true });
    fs.writeFileSync(posix, "a file is in the way");
    assert.equal(ensurePosixShims(info), false);
    assert.equal(detectSafeChainInstall(home, "win32").hasPosixShims, false);
  });
});

const INFO: SafeChainInstallInfo = {
  ...LINUX.safeChainInfo,
  availableShims: ["npm", "pip"],
  posixShims: ["npm"],
};

test("each shell has its own folder of shims", () => {
  const folder = (platform: NodeJS.Platform, shell: "bash" | "powershell"): string =>
    path.posix.basename(shimsFor(INFO, platform, shell).folder);
  assert.equal(folder("win32", "bash"), "posix-shims");
  assert.equal(folder("win32", "powershell"), "shims");
  assert.equal(folder("linux", "bash"), "shims");
  assert.deepEqual(shimsFor(INFO, "win32", "bash").tools, ["npm"]);
  assert.deepEqual(shimsFor({ ...INFO, posixShims: undefined }, "win32", "bash").tools, ["npm", "pip"]);

  assert.equal(safeChainRootOf({ ...INFO, binDir: "C:\\sc\\bin" }, "win32"), "C:\\sc");
  assert.equal(safeChainRootOf({ ...INFO, binDir: "C:\\sc\\bin" }, "linux"), undefined);
  assert.equal(safeChainRootOf(INFO, "linux"), "/home/pam/.safe-chain");
});
