import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { installHooks, uninstallHooks } from "../src/installer.ts";

const CLI_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/cli.ts");

function runCli(args: string[], stdin?: string) {
  return spawnSync(process.execPath, [CLI_PATH, ...args], {
    input: stdin,
    encoding: "utf8",
    timeout: 10000,
    windowsHide: true,
  });
}

test("CLI hook end-to-end: allows benign commands with empty JSON", () => {
  const res = runCli(
    ["hook", "--harness", "antigravity"],
    JSON.stringify({
      toolCall: { name: "run_command", args: { CommandLine: 'git commit -m "npm install"' } },
    }),
  );
  assert.equal(res.status, 0);
  assert.deepEqual(JSON.parse(res.stdout), {});
});

test("CLI hook end-to-end: blocks explicit Windows binary bypass", () => {
  const res = runCli(
    ["hook", "--harness", "antigravity"],
    JSON.stringify({
      toolCall: {
        name: "run_command",
        args: { CommandLine: '"C:\\Program Files\\nodejs\\npm.cmd" install safe-chain-test' },
      },
    }),
  );
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout) as { decision: string; reason: string };
  assert.equal(parsed.decision, "deny");
  assert.match(parsed.reason, /bypass/i);
});

test("CLI check subcommand returns exit code 2 on deny", () => {
  const res = runCli(["check", "/usr/bin/npm install express"]);
  assert.equal(res.status, 2);
  const parsed = JSON.parse(res.stdout) as { action: string };
  assert.equal(parsed.action, "deny");
});

test("installer is idempotent, preserves existing hooks, and uninstalls cleanly", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "scg-test-"));
  try {
    // Seed pre-existing user hooks in Claude Code & Antigravity
    const claudeFile = path.join(tmpHome, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.writeFileSync(
      claudeFile,
      JSON.stringify({
        theme: "dark",
        hooks: {
          PreToolUse: [
            { matcher: "Write", hooks: [{ type: "command", command: "echo keep-me" }] },
          ],
        },
      }),
    );

    const agyFile = path.join(tmpHome, ".gemini", "config", "hooks.json");
    fs.mkdirSync(path.dirname(agyFile), { recursive: true });
    fs.writeFileSync(
      agyFile,
      JSON.stringify({ "other-hook": { enabled: true, Stop: [] } }),
    );

    // Install twice to prove idempotency
    installHooks({ targets: ["antigravity", "claude", "codex"], cliPath: CLI_PATH, homeDir: tmpHome });
    installHooks({ targets: ["antigravity", "claude", "codex"], cliPath: CLI_PATH, homeDir: tmpHome });

    const claudeAfter = JSON.parse(fs.readFileSync(claudeFile, "utf8")) as {
      theme: string;
      hooks: { PreToolUse: unknown[] };
    };
    assert.equal(claudeAfter.theme, "dark");
    assert.equal(claudeAfter.hooks.PreToolUse.length, 2); // 1 existing + 1 guard (not duplicated!)

    const agyAfter = JSON.parse(fs.readFileSync(agyFile, "utf8")) as Record<string, unknown>;
    assert.ok("other-hook" in agyAfter);
    assert.ok("safe-chain-guard" in agyAfter);

    const codexFile = path.join(tmpHome, ".codex", "hooks.json");
    assert.ok(fs.existsSync(codexFile));

    // Uninstall cleanly without touching existing hooks
    uninstallHooks(["antigravity", "claude", "codex"], tmpHome);
    const claudeUninstalled = JSON.parse(fs.readFileSync(claudeFile, "utf8")) as {
      hooks: { PreToolUse: unknown[] };
    };
    assert.equal(claudeUninstalled.hooks.PreToolUse.length, 1);

    const agyUninstalled = JSON.parse(fs.readFileSync(agyFile, "utf8")) as Record<string, unknown>;
    assert.ok("other-hook" in agyUninstalled);
    assert.equal("safe-chain-guard" in agyUninstalled, false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
