import assert from "node:assert/strict";
import test from "node:test";
import { Findings } from "../../src/parser/findings.ts";
import { words } from "../support/lists.ts";
import { analyze, expectFinding, finding } from "../support/parser.ts";

/** What else a command does: it decides whether an install can be rewritten, and who has to look at it. */

test("other programs and output files make an install less plain", () => {
  const read = (note: (findings: Findings) => void): boolean[] => {
    const findings = new Findings();
    findings.invocations.push({
      tool: "npm",
      actualBinary: "npm",
      rawExecutable: "npm",
      subcommand: "i",
      segment: "npm i x",
      isExplicitBypass: false,
    });
    note(findings);
    const { isPurePackageCommand, isPureWithSafeOutputPipe, isSimpleInstall } = findings.toAnalysis();
    return [isPurePackageCommand, isPureWithSafeOutputPipe, isSimpleInstall];
  };
  assert.deepEqual(
    read(() => {}),
    [true, true, true],
  );
  assert.deepEqual(
    read((f) => f.noteNotPlain()),
    [true, true, false],
  );
  assert.deepEqual(
    read((f) => f.noteOutputUse()),
    [false, true, true],
  );
  assert.deepEqual(
    read((f) => f.noteOtherProgram()),
    [false, false, false],
  );
  assert.deepEqual(
    read((f) => f.refuse("why")),
    [false, false, false],
  );
  assert.deepEqual(new Findings().toAnalysis().isSimpleInstall, false);
});

test("a directory change or an output filter may stand next to an install, other programs may not", () => {
  expectFinding(
    "plain",
    words("cd chdir set-location sl pushd push-location").map((c) => `${c} app && npm i x`),
  );
  expectFinding("install", ["cd && npm i x", "cd $D && npm i x", "cd a* && npm i x", "cd -P a && npm i x"]);
  expectFinding("mixed", [
    "ls && npm i x",
    "npm i x; ls",
    "./cd a && npm i x",
    "A=1 cd a && npm i x",
    "nohup cd a && npm i x",
  ]);
  expectFinding("plain", [
    "npm i x | tail",
    "npm i x | tail -5",
    "npm i x | head -n 5",
    "npm i x | cat",
    "npm i x | wc -l",
    "npm i x | more",
    "npm i x | grep added",
    "npm i x | grep -i added | tail -1",
  ]);
  expectFinding(
    "plain",
    [
      "npm i x | select-object -Last 5",
      "npm i x | select -Last 5",
      "npm i x | out-string",
      "npm i x | out-null",
      "npm i x | measure-object -Line",
    ],
    "powershell",
  );
  expectFinding("piped", [
    "npm i x | cat ~/.ssh/id",
    "npm i x | tail $F",
    "npm i x | grep a b",
    "npm i x | grep $F",
    "npm i x | head a*",
    "npx x | tail",
  ]);
  expectFinding("mixed", [
    "npm i x | tee log",
    "npm i x | sort",
    "npm i x | ./tail",
    "npm i x && tail",
    "npm i x | nohup tail",
    "npm i x | A=1 tail",
    "npm i x | tail > log",
    "tail | npm i x",
  ]);
  assert.equal(finding("npm i x > log"), "piped"); // not pure: it writes a file
  assert.equal(analyze("npm i x > log").isPurePackageCommand, false);
  expectFinding("evade", ["npm i x & npm i y", "npm test & npm i y"]);
  expectFinding("none", ["npm test && ls", "npm --version", "npm test &"]);
});

test("an install is plain only when nothing else can happen", () => {
  expectFinding("plain", [
    "npm i x",
    "npm ci && npm i x",
    "npm i x 2>&1",
    "python -m pip install x",
    "python3 -m uv add x",
  ]);
  expectFinding("install", [
    "npm --version && npm i x",
    "npm i x || npm i y",
    "npm i 'a'$b",
    "npm i x*",
    "f() { npm i x; }",
    "npx x",
    "python -I -m pip install x",
    "npm i --prefix a x",
  ]);
  assert.notEqual(finding("./npm --version && npm i x"), "plain");
  assert.notEqual(finding("npm test && npm i x"), "plain");
  assert.notEqual(finding("npm i x <<< y"), "plain");
  assert.match(
    analyze("npm i github:u/r").warnings[0]!,
    /'github:u\/r' does not come from a package registry/,
  );
  assert.deepEqual(analyze("npm i x").warnings, []);
});
