import assert from "node:assert/strict";
import test from "node:test";
import { Findings } from "../../src/parser/findings.ts";
import * as programs from "../../src/parser/programs.ts";
import { decide } from "../support/decisions.ts";
import { words } from "../support/lists.ts";
import { analyze, expectFinding, finding } from "../support/parser.ts";

/** What else a command does: it decides whether an install can be rewritten, and who has to look at it. */

test("other programs and output files make an install less plain", () => {
  const read = (note: (findings: Findings) => void): boolean[] => {
    const findings = new Findings();
    findings.invocations.push({
      tool: "npm",
      program: "npm",
      written: "npm",
      subcommand: "i",
      segment: "npm i x",
      isExplicitBypass: false,
    });
    note(findings);
    const { installsAlone, isPlainInstall } = findings.toAnalysis();
    return [installsAlone, isPlainInstall];
  };
  assert.deepEqual(
    read((f) => f.addVerdict("plain")),
    [true, true],
  );
  assert.deepEqual(
    read((f) => f.addVerdict("unusual")),
    [true, false],
  );
  assert.deepEqual(
    read((f) => f.addVerdict("other")),
    [false, false],
  );
  assert.deepEqual(
    read((f) => f.refuse("why")),
    [false, false],
  );
  // Nobody said anything: then nothing is known
  assert.deepEqual(
    read(() => {}),
    [false, false],
  );
  assert.deepEqual(new Findings().toAnalysis().isPlainInstall, false);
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
  expectFinding("install", [
    "npm i x | cat ~/.ssh/id",
    "npm i x | tail $F",
    "npm i x | grep a b",
    "npm i x | grep $F",
    "npm i x | head a*",
    "npx x | tail",
    "npm i x | tee log",
  ]);
  expectFinding("mixed", [
    "npm i x | sort",
    "npm i x | ./tail",
    "npm i x && tail",
    "npm i x | nohup tail",
    "npm i x | A=1 tail",
    "npm i x | tail > log",
    "tail | npm i x",
  ]);
  assert.equal(finding("npm i x > log"), "install"); // not plain: it writes a file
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

/** Every program in the lists of the parser, and some that are in none of them. */
const PROGRAMS = [
  ...Object.values(programs).flatMap((list) => (list instanceof Set ? [...(list as Set<string>)] : [])),
  ...["my-tool", "./run.sh", "make", "sleep", "exit", "true", "python3", "corepack", "node"],
];
/** They only say which program comes next, so `time tail` is still `tail`. */
const PREFIXES = [...programs.KEYWORDS.bash, "env", "command"];

test("after an install, only cd passes", () => {
  const names = PROGRAMS.filter((name) => !PREFIXES.includes(name));
  const passed = names.filter((name) => decide(`npm ci; ${name} x`) !== "deny");
  const cdForms = [...programs.NAVIGATION];
  assert.deepEqual([...new Set(passed)].sort(), cdForms.sort());
});

test("before an install, only cd passes", () => {
  const names = PROGRAMS.filter((name) => !PREFIXES.includes(name));
  const passed = names.filter((name) => decide(`${name} x; npm ci`) !== "deny");
  assert.deepEqual([...new Set(passed)].sort(), [...programs.NAVIGATION].sort());
});

test("behind the pipe of an install, only filters and cd pass", () => {
  const names = PROGRAMS.filter((name) => !PREFIXES.includes(name));
  const passed = names.filter((name) => decide(`npm ci | ${name} x`) !== "deny");
  const harmless = [...programs.OUTPUT_FILTERS, ...programs.OUTPUT_SAVERS, ...programs.NAVIGATION];
  assert.deepEqual([...new Set(passed)].sort(), harmless.sort());
});
