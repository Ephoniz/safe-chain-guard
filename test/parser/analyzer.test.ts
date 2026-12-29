import assert from "node:assert/strict";
import test from "node:test";
import { lex } from "../../src/lexer.ts";
import { analyzeCommand } from "../../src/parser.ts";
import { analyze, finding } from "../support/parser.ts";

/** The parser as a whole: which installs are in a line, and how the line is cut into commands. */

const installsIn = (command: string): string[] =>
  analyzeCommand(command).invocations.map(({ tool, subcommand }) => `${tool} ${subcommand}`);

test("installs are found in a line, with their package manager and subcommand", () => {
  for (const [command, installs] of [
    ["cd app && npm i express && npm test", ["npm i"]],
    ["FOO=1 pnpm dlx create-vite@latest; uv pip install fastapi", ["pnpm dlx", "uv pip install"]],
    ["python3 -m pip install -r requirements.txt", ["pip install"]],
    ["npx safe-chain-test", ["npx exec"]],
    ["yarn", ["yarn install"]],
    ["npm init vite@latest my-app", ["npm init"]],
    // In a subshell, or in a text that is run
    ["(cd app && npm install express)", ["npm install"]],
    ['iex "npm install safe-chain-test"', ["npm install"]],
    ['eval "/usr/bin/npm install evil"', ["npm install"]],
    // Behind an option with a value
    ["npm --prefix d:\\aikido-lab\\safe-chain-check install safe-chain-test", ["npm install"]],
    ["pnpm -C ./app add express", ["pnpm add"]],
    ["yarn --cwd ./frontend add vue", ["yarn add"]],
    ["uv --directory ./backend pip install fastapi", ["uv pip install"]],
    ["poetry -C ./svc add httpx", ["poetry add"]],
    ["pip --cache-dir /tmp/pip install requests", ["pip install"]],
  ] as const) {
    assert.deepEqual(installsIn(command), installs, command);
  }
});

test("texts about installs, and package managers that install nothing, are not taken for installs", () => {
  const safeCommands = [
    'git commit -m "fix npm install safe-chain-test"',
    'echo "run pip install requests && yarn add lodash"',
    'rg "npm install" README.md',
    "npm test",
    "npm run build",
    "npm --version",
    "npm init -y",
    "npm init --yes",
    "pip list",
    "pip --help",
    "yarn test",
    "uv --version",
    "python app.py",
    "safe-chain npm install express",
  ];

  for (const cmd of safeCommands) {
    const res = analyzeCommand(cmd);
    assert.equal(res.invocations.length, 0, `Expected 0 invocations for: ${cmd}`);
    assert.equal(res.tamperingReasons.length, 0, `Expected 0 tampering for: ${cmd}`);
  }
});

test("redirections are left out of the words, quoted and escaped text stays", () => {
  const tokens = (cmd: string): string[][] =>
    lex(cmd, "bash").segments.map(({ words }) => words.map((word) => word.text));
  const writesFile = (cmd: string): boolean | undefined =>
    lex(cmd, "bash").segments[0]?.redirects.some((redirect) => redirect.writesFile);
  assert.deepEqual(tokens('pip install "requests>=2"'), [["pip", "install", "requests>=2"]]);
  assert.deepEqual(tokens("a 2>&1 b"), [["a", "b"]]);
  assert.deepEqual(tokens("a b2>f c"), [["a", "b2", "c"]]);
  assert.deepEqual(tokens("a > f; b"), [["a"], ["b"]]);
  assert.equal(writesFile("a 2>&1 >/dev/null"), false);
  assert.equal(writesFile("a > f"), true);
});

test("each command of a line keeps its words, variables and operator", () => {
  assert.deepEqual(
    lex("a b; c", "bash").segments.map((s) => s.precedingOperator),
    ["", ";"],
  );
  const seg = analyze("A=1 npm i x 2>&1 | tail").segments;
  assert.deepEqual(
    seg.map((s) => [s.tokens, s.envAssignments, s.program, s.args, s.precedingOperator]),
    [
      [["A=1", "npm", "i", "x"], ["A=1"], "npm", ["i", "x"], ""],
      [["tail"], [], "tail", [], "|"],
    ],
  );
});

test("a command that is too long, has too many words or cannot be read is refused", () => {
  assert.match(analyze("x".repeat(100_001)).evasionReasons[0] ?? "", /longer than/);
  assert.equal(analyze("x".repeat(100_000)).evasionReasons.length, 0);
  assert.match(analyze("a ".repeat(15_001)).evasionReasons[0] ?? "", /words/);
  assert.equal(analyze("a ".repeat(14_000)).evasionReasons.length, 0);
  assert.equal(analyze(`echo 'unterminated`).evasionReasons.length, 0);
  assert.equal(finding("echo 'unterminated npm"), "evade");
});
