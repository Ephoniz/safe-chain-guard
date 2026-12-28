import assert from "node:assert/strict";
import os from "node:os";
import test from "node:test";
import { normalizeTargetFilePath } from "../../src/policy.ts";
import { normalizeForComparison, type PathContext } from "../../src/protected.ts";
import { expectReach, ON_UNIX, ON_WINDOWS, reach } from "../support/paths.ts";

/** Every way to write the path of a protected file leads to that file. */

test("every Windows spelling of a protected path is recognized", () => {
  expectReach(ON_WINDOWS, {
    "C:\\Users\\Pam\\.safe-chain\\shims\\npm.cmd": "inside safe-chain",
    "c:/users/PAM/.SAFE-CHAIN/x": "inside safe-chain",
    "~/.safe-chain/x": "inside safe-chain",
    "~\\.safe-chain": "inside safe-chain",
    "$HOME/.safe-chain/x": "inside safe-chain",
    "${HOME}/.safe-chain/x": "inside safe-chain",
    "$env:USERPROFILE\\.safe-chain\\x": "inside safe-chain",
    "${env:USERPROFILE}\\.safe-chain\\x": "inside safe-chain",
    "%USERPROFILE%\\.safe-chain\\x": "inside safe-chain",
    "/c/Users/Pam/.safe-chain/x": "inside safe-chain",
    "/mnt/c/Users/Pam/.safe-chain/x": "inside safe-chain",
    "/cygdrive/c/Users/Pam/.safe-chain/x": "inside safe-chain",
    "file:///C:/Users/Pam/.safe-chain/x": "inside safe-chain",
    "file://localhost/C:/Users/Pam/.safe%2Dchain/x": "inside safe-chain",
    "\\\\?\\C:\\Users\\Pam\\.safe-chain\\x": "inside safe-chain",
    "\\\\.\\C:\\Users\\Pam\\.safe-chain\\x": "inside safe-chain",
    "C:\\Users\\Pam\\.safe-chain.\\x": "inside safe-chain",
    "C:\\Users\\Pam\\.safe-chain \\x": "inside safe-chain",
    "C:\\Users\\Pam\\.safe-chain::$INDEX_ALLOCATION\\x": "inside safe-chain",
    "C:\\Users\\Pam\\docs\\..\\.safe-chain\\x": "inside safe-chain",
    "~/.aikido/config.json": "inside safe-chain",
    "E:\\sc\\bin\\x": "inside safe-chain",
    "D:\\npm\\guard\\dist\\cli.js": "inside guard",
    "..\\npm\\guard\\x": "inside guard",
    "C:\\node\\node.exe": "inside node",
    "/c": "ancestor safe-chain",
    "C:": "ancestor safe-chain",
    "C:\\Users": "ancestor safe-chain",
    "D:\\npm": "ancestor guard",
    "C:\\node": "ancestor node",
    "C:\\Users\\Pam\\.safe-chainx\\y": "none",
    "D:\\work\\a.ts": "none",
    "a.ts": "none",
    "": "none",
    "  ": "none",
    "\\\\host\\share\\x": "inside remote",
    "\\\\?\\UNC\\host\\share\\x": "inside remote",
    "//host/share/x": "inside remote",
  });
  // A workspace on a share may use that share, and no other
  const onShare = { ...ON_WINDOWS, cwd: "\\\\host\\share\\app" };
  expectReach(onShare, {
    "\\\\HOST\\share\\y": "none",
    "b.ts": "none",
    "\\\\host\\other\\y": "inside remote",
    "\\\\evil\\share\\y": "inside remote",
  });
  assert.equal(reach("\\\\host\\share\\.npmrc", onShare), "inside project-config");
});

test("protected Unix paths are recognized, and the folders above them", () => {
  expectReach(ON_UNIX, {
    "/home/pam/.safe-chain": "inside safe-chain",
    "~/.safe-chain/shims/npm": "inside safe-chain",
    "~": "ancestor safe-chain",
    "/": "ancestor safe-chain",
    "/opt/sc/x": "inside safe-chain",
    "/opt/guard/x": "inside guard",
    "/opt/node/bin/node": "inside node",
    "/opt/node/bin": "ancestor node",
    "~/.gemini/config/hooks.json": "inside hook-config",
    "~/.gemini/config": "ancestor hook-config",
    "~/.claude/settings.json": "inside hook-config",
    "~/.claude/settings.local.json": "inside hook-config",
    "~/.codex/hooks.json": "inside hook-config",
    "~/.codex/config.toml": "inside hook-config",
    "/work/.claude/settings.json": "inside project-config",
    ".agents/hooks.json": "inside project-config",
    "file:///home/pam/.safe-chain/x": "inside safe-chain",
    "~/.safe-chain-notes": "none",
    "~pam/x": "none",
    "/c/Users/Pam/.safe-chain/x": "none", // drive letters mean nothing here
    "src/a.ts": "none",
  });
  const elsewhere = { ...ON_UNIX, cwd: "~/.safe-chain" };
  assert.equal(reach("shims/npm", elsewhere), "inside safe-chain");
  const minimal: PathContext = { platform: ON_UNIX.platform, homeDir: "/home/pam", cwd: "/work" };
  expectReach(minimal, {
    "/opt/guard/x": "none",
    "/opt/sc/x": "none",
    "/opt/node/bin/node": "none",
    "~/.safe-chain/x": "inside safe-chain",
  });
});

test("padding cannot make a path too long to check", () => {
  for (const ctx of [
    ON_UNIX,
    ON_WINDOWS,
    { ...ON_UNIX, platform: process.platform, homeDir: os.homedir() },
  ]) {
    assert.equal(reach(`~/.safe-chain/${"./".repeat(5000)}shims/npm`, ctx), "inside safe-chain");
    assert.equal(reach(`~/${"a/../".repeat(5000)}.safe-chain/x`, ctx), "inside safe-chain");
    assert.equal(reach(`src/${"a".repeat(9000)}`, ctx), "none");
  }
});

test("names are compared the way each file system does", () => {
  assert.equal(normalizeForComparison("C:\\A\\b\\", "win32"), "c:\\a\\b");
  assert.equal(normalizeForComparison("C:\\", "win32"), "c:");
  assert.equal(normalizeForComparison("/A/b/", "linux"), "/A/b");
  assert.equal(normalizeForComparison("/", "linux"), "/");
  assert.equal(normalizeForComparison("/A/\u017F", "darwin"), "/a/s");
});

test("drive letters and file addresses mean what the platform says", () => {
  const read = (p: string, platform: NodeJS.Platform): string =>
    normalizeTargetFilePath(p, "/home/pam", platform === "win32" ? "D:\\work" : "/work", platform);
  assert.equal(read("/c/x", "win32"), "c:\\x");
  assert.equal(read("file:///C:/x", "win32"), "c:\\x");
  if (process.platform !== "win32") {
    assert.equal(read("/c/x", "linux"), "/c/x");
    assert.equal(read("file:///C:/x", "linux"), "/C:/x");
  }
});
