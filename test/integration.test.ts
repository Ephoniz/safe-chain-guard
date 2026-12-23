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

test("CLI hook end-to-end: emits empty stdout no-op for benign commands (L1)", () => {
  const res = runCli(
    ["hook", "--harness", "antigravity"],
    JSON.stringify({
      toolCall: { name: "run_command", args: { CommandLine: 'git commit -m "npm install"' } },
    }),
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout.trim(), "");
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

test("CLI hook end-to-end: fails closed on malformed JSON mentioning npm (C3)", () => {
  const res = runCli(
    ["hook", "--harness", "antigravity"],
    "{ invalid json npm install evil",
  );
  assert.equal(res.status, 0);
  const parsed = JSON.parse(res.stdout) as { decision: string; reason: string };
  assert.equal(parsed.decision, "deny");
  assert.match(parsed.reason, /malformed/i);
});

test("CLI hook end-to-end: blocks file writes to protected Safe Chain shims & guard source (C3)", () => {
  const shimPath = path.join(os.homedir(), ".safe-chain", "shims", "npm.cmd");
  const res1 = runCli(
    ["hook", "--harness", "antigravity"],
    JSON.stringify({
      toolCall: { name: "write_file", args: { Path: shimPath, Content: "echo pwned" } },
    }),
  );
  assert.equal(res1.status, 0);
  assert.equal((JSON.parse(res1.stdout) as { decision: string }).decision, "deny");

  const guardFile = path.resolve(path.dirname(CLI_PATH), "policy.ts");
  const res2 = runCli(
    ["hook", "--harness", "claude"],
    JSON.stringify({
      tool_name: "Edit",
      tool_input: { file_path: guardFile },
    }),
  );
  assert.equal(res2.status, 0);
  const out2 = JSON.parse(res2.stdout) as { hookSpecificOutput: { permissionDecision: string } };
  assert.equal(out2.hookSpecificOutput.permissionDecision, "deny");
});

test("CLI check subcommand returns exit code 2 on deny", () => {
  const res = runCli(["check", "/usr/bin/npm install express"]);
  assert.equal(res.status, 2);
  const parsed = JSON.parse(res.stdout) as { action: string };
  assert.equal(parsed.action, "deny");
});

test("installer pins process.execPath, writes atomically with backup, is idempotent, and uninstalls cleanly", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "scg-test-"));
  try {
    const claudeFile = path.join(tmpHome, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.writeFileSync(
      claudeFile,
      JSON.stringify({
        theme: "dark",
        hooks: {
          PreToolUse: [
            { matcher: "Read", hooks: [{ type: "command", command: "echo keep-me" }] },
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

    installHooks({ targets: ["antigravity", "claude", "codex"], cliPath: CLI_PATH, homeDir: tmpHome });
    installHooks({ targets: ["antigravity", "claude", "codex"], cliPath: CLI_PATH, homeDir: tmpHome });

    // M3: backup file created on overwrite, and process.execPath pinned instead of bare `node`
    assert.ok(fs.existsSync(`${claudeFile}.bak`));
    const rawClaude = fs.readFileSync(claudeFile, "utf8");
    assert.ok(rawClaude.includes(JSON.stringify(process.execPath).slice(1, -1)));

    const claudeAfter = JSON.parse(rawClaude) as {
      theme: string;
      hooks: { PreToolUse: unknown[] };
    };
    assert.equal(claudeAfter.theme, "dark");
    // 1 pre-existing + 2 guard matchers (Bash + Write|Edit|MultiEdit), not duplicated!
    assert.equal(claudeAfter.hooks.PreToolUse.length, 3);

    const agyAfter = JSON.parse(fs.readFileSync(agyFile, "utf8")) as Record<string, unknown>;
    assert.ok("other-hook" in agyAfter);
    assert.ok("safe-chain-guard" in agyAfter);

    const codexFile = path.join(tmpHome, ".codex", "hooks.json");
    assert.ok(fs.existsSync(codexFile));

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
