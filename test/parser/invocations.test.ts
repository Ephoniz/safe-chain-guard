import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCommand } from "../../src/parser.ts";
import { analyze } from "../support/parser.ts";

/** Installs that go around the shims of Safe Chain, and what the user is told about them. */

/** For each install in the command: does it go around the shims? */
const goAround = (command: string): boolean[] =>
  analyzeCommand(command).invocations.map((install) => install.isExplicitBypass);

test("an install by full path, with an extension or behind a backslash goes around the shims", () => {
  for (const command of [
    '"C:\\Program Files\\nodejs\\npm.cmd" install lodash',
    '& "C:\\Program Files\\nodejs\\npm.ps1" i lodash',
    "/usr/bin/npm install lodash",
    "/opt/homebrew/bin/pip3 install requests",
    "npm.ps1 install express",
    "\\npm install express",
    "command npm install express",
    "command -p pip install requests",
    "/usr/bin/python3 -m pip install requests",
    'eval "/usr/bin/npm install evil"',
  ]) {
    assert.deepEqual(goAround(command), [true], command);
  }
});

test("an install by its name, or through a shim by the full path, does not go around the shims", () => {
  for (const command of [
    "cd app && npm i express && npm test",
    '"C:\\Users\\Pam\\.safe-chain\\shims\\npm.cmd" install express',
  ]) {
    assert.deepEqual(goAround(command), [false], command);
  }
});

test("the reason names the virtualenv to activate, or the escaped alias", () => {
  assert.match(
    analyze("/v/bin/pip install x").invocations[0]!.bypassReason!,
    /source \/v\/bin\/activate && pip install/,
  );
  assert.match(
    analyze("D:\\v\\Scripts\\pip.exe install x", "powershell").invocations[0]!.bypassReason!,
    /D:\\v\\Scripts\\Activate\.ps1; pip install/,
  );
  assert.doesNotMatch(analyze("/usr/sbin/pip install x").invocations[0]!.bypassReason!, /virtualenv/);
  assert.match(analyze("\\npm i x").invocations[0]!.bypassReason!, /alias escape/);
});
