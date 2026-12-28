import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  ANTIGRAVITY_FILE_MATCHER,
  getConfigPath,
  installHooks,
  uninstallHooks,
} from "../../src/installer.ts";
import { evaluateFileWrite } from "../../src/policy.ts";
import type { HarnessKind } from "../../src/types.ts";
import { AGENTS } from "../support/agents.ts";
import { installSafeChain, withTempFolder } from "../support/folders.ts";

/** What is installed for each agent. */

test("each agent gets its own hooks, and uninstalling twice is harmless", () => {
  withTempFolder((home) => {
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

test("Git Bash shims are made on Windows, for Claude Code only", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32", ["npm", "npx"]);
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    const root = path.join(home, ".safe-chain");
    const posix = path.join(root, "posix-shims");
    const install = (platform: NodeJS.Platform, target: HarnessKind, dryRun = false): string =>
      installHooks({ targets: [target], cliPath, homeDir: home, platform, dryRun, nodeExecPath: "/node" })[0]!
        .message;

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

test("the hook of Antigravity runs for every tool that writes files", () => {
  for (const name of ["write_file", "edit_file", "write_to_file", "replace_file_content"]) {
    assert.match(name, new RegExp(`^(?:${ANTIGRAVITY_FILE_MATCHER})$`));
  }
});

test("the file with the hooks of each agent is protected", () => {
  // Two lists name these files: where to install, in installer/agents.ts, and what to protect
  const homeDir = path.resolve("home", "pam");
  for (const agent of AGENTS) {
    const file = getConfigPath(agent, homeDir);
    assert.match(evaluateFileWrite([file], { homeDir }).reason ?? "", /protected agent hook config/, file);
  }
});
