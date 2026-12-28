import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { evaluateFileWrite, normalizeTargetFilePath } from "../../src/policy.ts";
import { WINDOWS } from "../support/computers.ts";

/** The edit tools of the agents may not write to a protected file, whatever name they use for it. */

test("Safe Chain, the hooks of each agent and the guard cannot be written, other files can", () => {
  const home = path.join(os.tmpdir(), "fake-home");
  const guard = path.join(os.tmpdir(), "safe-chain-guard-install");
  const write = (file: string): string =>
    evaluateFileWrite([file], { homeDir: home, guardRootDir: guard }).action;
  for (const file of [
    path.join(home, ".safe-chain", "shims", "npm.cmd"),
    path.join(home, ".claude", "settings.json"),
    path.join(home, ".gemini", "config", "hooks.json"),
    path.join(home, ".codex", "hooks.json"),
    path.join(guard, "src", "policy.ts"),
  ])
    assert.equal(write(file), "deny", file);
  assert.equal(write(path.join(os.tmpdir(), "scranton-branch", "index.ts")), "allow");
});

test("the home folder, the project and the odd names of Windows are read as the system reads them", () => {
  const home = path.join(os.tmpdir(), "scranton-home");
  const project = path.join(os.tmpdir(), "scranton-project");
  for (const file of [
    "~/.claude/settings.json",
    "~/.safe-chain/shims/npm.cmd",
    "$HOME/.safe-chain/certs/ca-key.pem",
    "%USERPROFILE%\\.codex\\hooks.json",
    ".agents/hooks.json",
    ".claude/settings.local.json",
    ".npmrc",
    "uv.toml",
  ])
    assert.equal(evaluateFileWrite([file], { homeDir: home, cwd: project }).action, "deny", file);

  // Windows ignores a point or a space at the end, and `::$DATA` is the file itself
  const settings = path.join(home, ".claude", "settings.json");
  for (const file of [`${settings}.`, `${settings} `, `${settings}::$DATA`])
    assert.equal(evaluateFileWrite([file], { homeDir: home, platform: "win32" }).action, "deny", file);
});

test("other spellings of a protected file, and files on other computers, are denied", () => {
  const winWrite = (p: string, cwd = "D:\\work"): string =>
    evaluateFileWrite([p], { ...WINDOWS, cwd }).action;
  for (const p of [
    "\\\\?\\C:\\Users\\Pam\\.claude\\settings.json",
    "C:\\Users\\Pam\\.claude::$INDEX_ALLOCATION\\settings.json",
    "C:\\Users\\Pam\\.codex\\hooks.json::$DATA",
    "C:\\Users\\Pam\\x\\...\\..\\..\\.safe-chain\\shims\\npm.cmd",
    "\\\\attacker.example\\share\\notes.md",
    "\\\\localhost\\C$\\Users\\Pam\\.safe-chain\\shims\\npm.cmd",
    "\\\\?\\UNC\\attacker.example\\share\\x",
    "/c/Users/Pam/.codex/hooks.json",
    "C:\\USERS\\pam\\.CODEX\\config.toml",
    "d:\\npm\\guard\\dist\\cli.js",
    "file:///C:/Users/Pam/.codex/hooks.json",
  ]) {
    assert.equal(winWrite(p), "deny", p);
  }
  assert.equal(winWrite("D:\\work\\src\\a.ts"), "allow");
  assert.equal(
    winWrite("\\\\wsl.localhost\\Ubuntu\\home\\pam\\app\\a.ts", "\\\\wsl.localhost\\Ubuntu\\home\\pam\\app"),
    "allow",
  );

  assert.equal(
    normalizeTargetFilePath("/Work/.claude/\u017Fettings.json", "/home/pam", "/", "darwin"),
    "/work/.claude/settings.json",
  );
  for (const p of ["bunfig.toml", "sub/.npmrc", ".codex/config.toml", ".aikido", "~/.aikido/config.json"]) {
    assert.equal(
      evaluateFileWrite([p], { platform: "linux", homeDir: "/home/pam", cwd: "/work" }).action,
      "deny",
      p,
    );
  }
});
