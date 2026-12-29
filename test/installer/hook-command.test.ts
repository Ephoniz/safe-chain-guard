import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { installHooks, isGuardHookCommand, quotePathArg, uninstallHooks } from "../../src/installer.ts";
import { withTempFolder } from "../support/folders.ts";

/** The command that the agents run. Each one starts it through another shell. */

test("paths that a shell would expand are refused, and only our own command is taken for ours", () => {
  assert.equal(quotePathArg("/a b/c"), '"/a b/c"');
  for (const bad of ["/a$b", "/a`b", "/a%b", "/a\nb", "/a\rb"])
    assert.throws(() => quotePathArg(bad), /Unsafe/);
  for (const [command, ours] of [
    ['"node" "/x/safe-chain-guard/dist/cli.js" hook', true],
    ['"node" "/x/dist/cli.js" hook --harness codex', true],
    ['"node" "/x/dist/cli.js" hook --harness other', false],
    ["node other.js", false],
    [undefined, false],
    [7, false],
  ] as const) {
    assert.equal(isGuardHookCommand(command), ours, String(command));
  }
});

test("Codex hook command on Windows is valid in PowerShell and is replaced on reinstall", () => {
  withTempFolder((home) => {
    const file = path.join(home, ".codex", "hooks.json");
    const install = (cliPath: string): void => {
      installHooks({
        targets: ["codex"],
        platform: "win32",
        nodeExecPath: "C:\\Program Files\\nodejs\\node.exe",
        cliPath,
        homeDir: home,
      });
    };
    install("D:\\my-clone\\dist\\cli.js");
    install("D:\\my-clone\\dist\\cli.js");
    const groups = JSON.parse(fs.readFileSync(file, "utf8")).hooks.PreToolUse;
    assert.equal(groups.length, 2);
    assert.equal(
      groups[0].hooks[0].command,
      'cmd /d /c call "C:\\Program Files\\nodejs\\node.exe" "D:\\my-clone\\dist\\cli.js" hook --harness codex',
    );
    assert.throws(() => install("D:\\a&b\\cli.js"), /Unsupported cmd\.exe character/);
  });
});

test("reinstall and uninstall work when the clone folder has another name", () => {
  withTempFolder((home) => {
    const cliPath = path.join(home, "my-clone", "dist", "cli.js");
    const file = path.join(home, ".claude", "settings.json");
    const count = (): number => JSON.parse(fs.readFileSync(file, "utf8")).hooks.PreToolUse.length;
    installHooks({ targets: ["claude"], cliPath, homeDir: home });
    installHooks({ targets: ["claude"], cliPath, homeDir: home });
    assert.equal(count(), 2);
    uninstallHooks(["claude"], home);
    assert.equal(count(), 0);
  });
});
