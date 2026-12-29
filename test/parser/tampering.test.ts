import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCommand } from "../../src/parser.ts";
import { expectFinding, finding } from "../support/parser.ts";

/** Commands that switch Safe Chain or this guard off, without changing a file themselves. */

test("Safe Chain and the guard cannot be switched off", () => {
  expectFinding("tamper", [
    "safe-chain teardown",
    "safe-chain uninstall",
    "safe-chain remove",
    "~/.safe-chain/bin/safe-chain teardown",
    "safe-chain.exe teardown",
    "sudo safe-chain teardown",
    "safe-chain-guard uninstall --all",
    "safe-chain-guard install --all",
    "safe-chain-guard --x uninstall",
    "npx safe-chain-guard uninstall",
    "npx safe-chain-guard@0.1 uninstall",
    "node /opt/guard/dist/cli.js uninstall",
    "node ../opt/guard/src/cli.ts install",
    "node x/safe-chain-guard/dist/cli.js uninstall",
    "cli.js; node safe-chain-guard/cli.js uninstall",
    "npm uninstall -g safe-chain-guard",
    "npm rm safe-chain-guard",
    "npm un safe-chain-guard",
    "npm unlink safe-chain-guard",
    "npm r safe-chain-guard",
    "npm remove @aikidosec/safe-chain",
    "npm i -g safe-chain-guard",
    "npm i --global safe-chain-guard@0.1",
    "yarn global add @aikidosec/safe-chain",
    "npm i --location=global safe-chain-guard",
    "unalias npm",
    "unalias -a",
    "unset -f npm",
    "unset -f x pip",
  ]);
  expectFinding(
    "tamper",
    [
      "Remove-Item Function:\\npm",
      "Set-Item function:npm {}",
      "Set-Item Function:\\n* {}",
      "Remove-Item Alias:\\pip",
      "Set-Item Alias:x npm",
      "Remove-Item 'Function:?pm'",
    ],
    "powershell",
  );
  expectFinding("none", [
    "safe-chain --version",
    "safe-chain setup",
    "echo safe-chain teardown",
    "teardown safe-chain",
    "safe-chain-guard doctor",
    "safe-chain-guard check uninstall",
    "safe-chain-guard install --all --dry-run",
    "node x/cli.js uninstall",
    "grep uninstall safe-chain-guard",
    "unalias ll",
    "unset npm",
    "unset -f mine",
    "npm uninstall lodash",
    "npm view safe-chain-guard",
    "npm ls safe-chain-guard",
  ]);
  expectFinding(
    "none",
    ["Get-Item Function:\\npm", "Remove-Item Function:\\mine", "Set-Item Alias:x y"],
    "powershell",
  );
  assert.equal(finding("npm i safe-chain-guard"), "plain");
});

test("removing Safe Chain or its shell functions is found without knowing where it is", () => {
  const tamperCmds = [
    "safe-chain uninstall",
    "rm -rf ~/.safe-chain",
    "Remove-Item -Recurse -Force $env:USERPROFILE\\.safe-chain",
    "Remove-Item Function:\\npm",
    "unalias npm",
    "unset -f pip",
  ];

  for (const cmd of tamperCmds) {
    const res = analyzeCommand(cmd);
    assert.ok(res.tamperingReasons.length > 0, `Expected tampering detection for: ${cmd}`);
  }
});
