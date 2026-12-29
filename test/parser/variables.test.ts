import assert from "node:assert/strict";
import test from "node:test";
import type { Dialect } from "../../src/lexer.ts";
import { Variables } from "../../src/parser/variables.ts";
import { WorkBudget } from "../../src/parser/work-budget.ts";
import { expectFinding, firstCall } from "../support/parser.ts";

/** Variables that are set in a command: some change where an install goes, others hide a package manager. */

test("variables remember what matters for a later install", () => {
  const read = (command: string, dialect?: Dialect): Array<string | boolean | null> => {
    const variables = new Variables(new WorkBudget());
    variables.note(firstCall(command, dialect));
    return [variables.firstUnsafe, variables.changesPath, variables.holdsManager];
  };
  assert.deepEqual(read("A=1 npm"), [null, false, false]);
  assert.deepEqual(read("p=npm"), [null, false, true]);
  assert.deepEqual(read("export A=1 PATH=x"), [null, true, false]);
  assert.deepEqual(read("export HTTPS_PROXY=x HTTP_PROXY=y"), ["HTTPS_PROXY", false, false]);
  assert.deepEqual(read("echo HTTPS_PROXY=x"), [null, false, false]);
  assert.deepEqual(read("$env:HTTPS_PROXY = 'npm'", "powershell"), ["HTTPS_PROXY", false, true]);
  assert.deepEqual(read("si env:Path npm", "powershell"), [null, true, true]);
  assert.deepEqual(read("si x npm", "powershell"), [null, false, false]);
});

test("variables that change where an install goes are noticed, before and after it", () => {
  expectFinding("tamper", [
    "NPM_CONFIG_REGISTRY=x npm i y",
    "export HTTPS_PROXY=x; npm i y",
    "declare -x NPM_CONFIG_REGISTRY=x; npm i y",
    "set HTTPS_PROXY=x; npm i y",
    "env HTTPS_PROXY=x npm i y",
    "npm i y; export NPM_CONFIG_REGISTRY=x",
    "bash -c 'NPM_CONFIG_REGISTRY=x npm i y'",
  ]);
  expectFinding("evade", [
    "PATH=x npm i y",
    "export PATH=x; npm i y",
    "PATH+=:x npm i y",
    "path=x npm i y",
    "typeset PATH=x; npm i y",
  ]);
  expectFinding("none", ["PATH=x npm test", "export HTTPS_PROXY=x; npm test", "export"]);
  expectFinding(
    "tamper",
    [
      "$env:HTTPS_PROXY = 'x'; npm i y",
      "Set-Item env:HTTPS_PROXY x; npm i y",
      "si env:HTTPS_PROXY x; npm i y",
      "New-Item env:HTTPS_PROXY x; npm i y",
      "ni env:HTTPS_PROXY x; npm i y",
    ],
    "powershell",
  );
  expectFinding("evade", ["$env:PATH = 'x'; npm i y", "Set-Item env:PATH x; npm i y"], "powershell");
  expectFinding("mixed", ["Set-Item x HTTPS_PROXY; npm i y", "export A=1; npm i y"], "powershell");
});
