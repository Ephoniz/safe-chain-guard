import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath, installHooks, uninstallHooks } from "../../src/installer.ts";
import { withTempFolder } from "../support/folders.ts";

/** The settings of the agents belong to the user: everything that is not ours must survive. */

test("other settings survive, and broken files are not overwritten", () => {
  withTempFolder((home) => {
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    const file = getConfigPath("claude", home);
    const install = (extra: object = {}) =>
      installHooks({ targets: ["claude"], cliPath, homeDir: home, ...extra });
    fs.mkdirSync(path.dirname(file), { recursive: true });

    for (const broken of ["[]", "null", "7", '"text"', "{oops"]) {
      fs.writeFileSync(file, broken);
      assert.throws(() => install(), broken);
      assert.equal(fs.readFileSync(file, "utf8"), broken);
    }
    fs.writeFileSync(file, " \n");
    install();

    const mine = { matcher: "Bash", hooks: [{ type: "command", command: "mine" }] };
    const odd = [null, 7, {}, { hooks: 7 }, { hooks: [null, 7, {}] }];
    const before = {
      env: { A: "1" },
      note: "run dist/cli.js hook --harness claude --mode strict",
      hooks: { PreToolUse: [mine, ...odd], Stop: [mine] },
    };
    const text = JSON.stringify(before);
    fs.writeFileSync(file, text);
    const dry = install({ dryRun: true });
    assert.equal(fs.readFileSync(file, "utf8"), text);
    assert.match(dry[0]!.message, /^\[dry-run\] Would write Claude Code/);

    const done = install();
    assert.equal(done.length, 1);
    assert.deepEqual([done[0]!.changed, done[0]!.dryRun], [true, false]);
    assert.match(done[0]!.message, /^Installed Claude Code .*\(hybrid mode\)/); // `note` is not a hook
    assert.equal(fs.readFileSync(`${file}.bak`, "utf8"), text);
    const after = JSON.parse(fs.readFileSync(file, "utf8")) as typeof before;
    assert.deepEqual([after.env, after.note, after.hooks.Stop], [before.env, before.note, before.hooks.Stop]);
    assert.deepEqual(after.hooks.PreToolUse.slice(0, -2), before.hooks.PreToolUse);
    assert.equal(after.hooks.PreToolUse.length, before.hooks.PreToolUse.length + 2);

    const wouldRemove = uninstallHooks(["claude"], home, true);
    assert.match(wouldRemove[0]!.message, /^\[dry-run\] Would remove claude/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), after);
    assert.match(uninstallHooks(["claude"], home)[0]!.message, /^Removed claude/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), before);
    assert.deepEqual(fs.readdirSync(path.dirname(file)).sort(), ["settings.json", "settings.json.bak"]);
  });
});

test("installing twice adds our hooks once, next to other hooks, and uninstalling removes only ours", () => {
  withTempFolder((home) => {
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    const claudeFile = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(claudeFile), { recursive: true });
    fs.writeFileSync(
      claudeFile,
      JSON.stringify({
        theme: "dark",
        hooks: {
          PreToolUse: [{ matcher: "Read", hooks: [{ type: "command", command: "echo keep-me" }] }],
        },
      }),
    );

    const agyFile = path.join(home, ".gemini", "config", "hooks.json");
    fs.mkdirSync(path.dirname(agyFile), { recursive: true });
    fs.writeFileSync(agyFile, JSON.stringify({ "other-hook": { enabled: true, Stop: [] } }));

    installHooks({ targets: ["antigravity", "claude", "codex"], cliPath, homeDir: home });
    installHooks({ targets: ["antigravity", "claude", "codex"], cliPath, homeDir: home });

    // The old file is kept, and the hook does not depend on which `node` comes first on PATH
    assert.ok(fs.existsSync(`${claudeFile}.bak`));
    const rawClaude = fs.readFileSync(claudeFile, "utf8");
    assert.ok(rawClaude.includes(JSON.stringify(process.execPath).slice(1, -1)));

    const claudeAfter = JSON.parse(rawClaude) as {
      theme: string;
      hooks: { PreToolUse: unknown[] };
    };
    assert.equal(claudeAfter.theme, "dark");
    // The one that was there, one of ours for commands and one for files
    assert.equal(claudeAfter.hooks.PreToolUse.length, 3);

    const agyAfter = JSON.parse(fs.readFileSync(agyFile, "utf8")) as Record<string, unknown>;
    assert.ok("other-hook" in agyAfter);
    assert.ok("safe-chain-guard" in agyAfter);

    const codexFile = path.join(home, ".codex", "hooks.json");
    assert.ok(fs.existsSync(codexFile));

    uninstallHooks(["antigravity", "claude", "codex"], home);
    const claudeUninstalled = JSON.parse(fs.readFileSync(claudeFile, "utf8")) as {
      hooks: { PreToolUse: unknown[] };
    };
    assert.equal(claudeUninstalled.hooks.PreToolUse.length, 1);

    const agyUninstalled = JSON.parse(fs.readFileSync(agyFile, "utf8")) as Record<string, unknown>;
    assert.ok("other-hook" in agyUninstalled);
    assert.equal("safe-chain-guard" in agyUninstalled, false);
  });
});

test("strict mode, the permissions of the file and a hook that was added to our group survive a reinstall", () => {
  withTempFolder((home) => {
    const file = path.join(home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify({ env: { TOKEN: "x" } }), { mode: 0o600 });
    const cliPath = path.join(home, "safe-chain-guard", "dist", "cli.js");
    installHooks({ targets: ["claude"], cliPath, homeDir: home, mode: "strict" });
    if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600);

    const config = JSON.parse(fs.readFileSync(file, "utf8"));
    config.hooks.PreToolUse[0].hooks.push({ type: "command", command: "my-own-hook" });
    fs.writeFileSync(file, JSON.stringify(config));
    installHooks({ targets: ["claude"], cliPath, homeDir: home });
    const text = fs.readFileSync(file, "utf8");
    assert.match(text, /--mode strict/);
    assert.match(text, /my-own-hook/);
    uninstallHooks(["claude"], home);
    assert.match(fs.readFileSync(file, "utf8"), /my-own-hook/);
    assert.doesNotMatch(fs.readFileSync(file, "utf8"), /safe-chain-guard/);
  });
});

test("a settings file keeps its permissions", { skip: process.platform === "win32" }, () => {
  withTempFolder((home) => {
    const file = getConfigPath("claude", home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "{}");
    fs.chmodSync(file, 0o664);
    installHooks({ targets: ["claude"], cliPath: "/x/safe-chain-guard/cli.js", homeDir: home });
    assert.equal(fs.statSync(file).mode & 0o777, 0o664);
  });
});
