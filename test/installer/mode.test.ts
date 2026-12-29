import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { getConfigPath, installHooks, modeFromAnswer } from "../../src/installer.ts";
import type { EnforcementMode } from "../../src/types.ts";
import { withTempFolder } from "../support/folders.ts";

test("only our own hooks decide which mode is installed now", () => {
  withTempFolder((home) => {
    const file = getConfigPath("claude", home);
    const theirs = { hooks: [{ type: "command", command: "my-linter --mode strict" }] };
    const note = "safe-chain-guard hook --mode strict";
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ note, hooks: { PreToolUse: [theirs] } }));
    const install = (mode?: EnforcementMode): string =>
      installHooks({ targets: ["claude"], cliPath: "/x/dist/cli.js", homeDir: home, mode })[0]!.message;
    assert.match(install(), /\(hybrid mode\)/);
    install("safe");
    assert.match(install(), /\(safe mode\)/);
  });
});

test("the answer to the question picks the mode", () => {
  const answers = {
    "": undefined,
    " ": undefined,
    "1": "hybrid",
    " 2 ": "safe",
    "3": "unknown",
    y: "unknown",
    "12": "unknown",
    toString: "unknown",
  };
  for (const [answer, mode] of Object.entries(answers)) assert.equal(modeFromAnswer(answer), mode, answer);
});
