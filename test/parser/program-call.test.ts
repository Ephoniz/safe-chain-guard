import assert from "node:assert/strict";
import test from "node:test";
import type { Dialect } from "../../src/lexer.ts";
import { words } from "../support/lists.ts";
import { analyze, expectFinding, firstCall } from "../support/parser.ts";

/** Which program a command starts, after variables and words such as `sudo`, `env` and `nice`. */

test("the program is found behind variables and wrappers, and those are remembered", () => {
  const read = (command: string, dialect?: Dialect): string => {
    const { env, via, program, argTexts } = firstCall(command, dialect);
    const assigned = env.map(({ name, value }) => `${name}=${value}`);
    return [assigned.join(","), [...via].join(","), program?.text ?? "-", argTexts.join(" ")].join("|");
  };
  for (const [command, expected] of [
    ["npm i x", "||npm|i x"],
    ["A=1 B=2 npm i", "A=1,B=2||npm|i"],
    ["A=1", "A=1||-|"],
    ["A+=1 npm", "A=1||npm|"],
    ['"A"=1 npm', "||A=1|npm"],
    ["fi", "|other|-|"],
    ["! time -p npm i", "|other|npm|i"],
    ["sudo -E -u pam A=1 npm i", "A=1|sudo|npm|i"],
    ["doas npm", "|sudo|npm|"],
    ["env A=1 B=2 npm i", "A=1,B=2|other|npm|i"],
    ["env -- A=1 npm i", "A=1|other|npm|i"],
    ["env -i npm", "||env|-i npm"],
    ["nohup A=1 npm", "|other|A=1|npm"],
    ["nice -n 5 -5 npm i", "|other|npm|i"],
    ["nice -n5 --x npm i", "||nice|-n5 --x npm i"],
    ["command -p -- npm i", "|command|npm|i"],
    ["command -v npm", "||command|-v npm"],
    ["corepack --x pnpm@9 add", "|corepack|pnpm@9|add"],
    ["corepack enable", "||corepack|enable"],
    ["safe-chain --x npm i", "|safe-chain|npm|i"],
    ["safe-chain python3 -m pip", "|safe-chain|python3|-m pip"],
    ["safe-chain setup", "||safe-chain|setup"],
    ["/tmp/safe-chain npm i", "||/tmp/safe-chain|npm i"],
    ["sudo nohup command npm i", "|sudo,other,command|npm|i"],
    ["$x npm", "||$x|npm"],
    ["/usr/bin/env npm", "||/usr/bin/env|npm"],
  ] as const) {
    assert.equal(read(command), expected, command);
  }
  assert.equal(read("A=1 npm", "cmd"), "||A=1|npm");
  assert.equal(read("nice npm", "cmd"), "||nice|npm");
  assert.equal(read("call npm i", "cmd"), "|other|npm|i");
  assert.equal(read("else npm i", "cmd"), "|other|npm|i");
  assert.equal(read("trap npm i", "powershell"), "|other|npm|i");
});

test("words before the program do not hide an install, and decide whether it goes through Safe Chain", () => {
  expectFinding("install", [
    "nohup npm i x",
    "env npm i x",
    "env A=1 B=2 npm i x",
    "env -- npm i x",
    "A=1 npm i x",
    "A=1 B=2 npm i x",
    "A+=1 npm i x",
    "time npm i x",
    "time -p npm i x",
    "nice npm i x",
    "nice -5 npm i x",
    "nice -n5 npm i x",
    "nice -n 5 npm i x",
    "nice --adjustment=5 npm i x",
    "ionice -t npm i x",
    "ionice -c 2 npm i x",
    "ionice -c2 npm i x",
    "stdbuf -oL npm i x",
    "stdbuf -o0 npm i x",
    "! npm i x",
    "nohup nice npm i x",
    "if npm i x",
    "while npm i x",
    "until npm i x",
    "then npm i x",
    "else npm i x",
    "elif npm i x",
    "do npm i x",
  ]);
  expectFinding("none", [
    "fi",
    "done",
    "nohup",
    "env",
    "env A=1",
    "time",
    "A=1",
    "A=1 npm test",
    "nice npm test",
    "sudo npm test",
    "command npm test",
    "command -v npm",
    "command -V npm",
    "command",
  ]);
  expectFinding("evade", [
    "env -i npm i x",
    "env -u A npm i x",
    "nice --brand-new npm i x",
    "stdbuf -o L npm i x",
    "sudo npm i x",
    "sudo -E npm i x",
    "sudo -u pam npm i x",
    "sudo -H -u pam A=1 npm i x",
    "doas npm i x",
  ]);
  expectFinding("bypass", ["command npm i x", "command -p npm i x", "command -- npm i x", "\\npm i x"]);
  expectFinding("none", [
    "safe-chain npm i x",
    "/home/pam/.safe-chain/bin/safe-chain npm i x",
    "~/.safe-chain/bin/safe-chain npm i x",
    "safe-chain --verbose npm i x",
    "safe-chain ls",
  ]);
  expectFinding("evade", [
    "/tmp/safe-chain npm i x",
    "./safe-chain npm i x",
    "/home/pam/.safe-chain/shims/safe-chain npm i x",
    "/home/pam/.safe-chain/bin/../../x/safe-chain npm i x",
  ]);
  // The shims by full path are the real thing; other folders with that name are not
  expectFinding("install", [
    "/home/pam/.safe-chain/shims/npm i x",
    "/home/pam/.safe-chain/posix-shims/npm i x",
  ]);
  expectFinding("bypass", [
    "/home/pam/.safe-chain/bin/npm i x",
    "/x/.safe-chain/shims/npm i x",
    "/home/pam/.safe-chain/shims/../../npm i x",
    "/home/pam/.safe-chain/shims/x/npm i x",
    "npm.cmd i x",
    "npm.exe i x",
  ]);
  expectFinding("install", ["return npm i x"], "powershell");
  expectFinding("mixed", ["else { npm i x }", "try { npm i x }", "finally { npm i x }"], "powershell"); // the braces are not modelled: denied

  assert.equal(analyze("corepack pnpm@9 add x").invocations[0]!.actualBinary, "corepack");
  assert.equal(analyze("corepack --x yarn add x").invocations[0]!.actualBinary, "corepack");
  assert.deepEqual(
    words("use up install prepare hydrate pack").map(
      (s) => analyze(`corepack ${s} x`).invocations[0]?.subcommand,
    ),
    words("use up install prepare hydrate pack"),
  );
  expectFinding("none", ["corepack enable", "corepack", "corepack --version", "corepack disable"]);
});
