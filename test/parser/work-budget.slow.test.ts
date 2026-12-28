import assert from "node:assert/strict";
import test from "node:test";
import { analyzeCommand } from "../../src/parser.ts";
import { evaluateCommand } from "../../src/policy.ts";
import type { PolicyOptions, ShellFlavor } from "../../src/types.ts";
import { LINUX, WINDOWS } from "../support/computers.ts";
import { decide, expectAll } from "../support/decisions.ts";
import { numbered, shorten } from "../support/lists.ts";

/** Commands made to keep the guard busy: it must answer before the agent stops waiting for the hook. */

test("long rows of the same thing are read in time", () => {
  const inputs: Array<[string, ShellFlavor]> = [
    [`npm i x; ${"*".repeat(5000)}z x`, "bash"],
    [`npm i x; ${"/".repeat(90_000)}x a`, "bash"],
    [`npm i x; mv f ${"/".repeat(90_000)}home/pam`, "bash"],
    [`npm i x; mv ${"/".repeat(90_000)}a /home/pam`, "bash"],
    [`npm i x; si ${"env:a ".repeat(12_000)}`, "bash"],
    [`& (a)${")".repeat(12)};`.repeat(4900), "powershell"],
  ];
  for (const [input, shell] of inputs) {
    const start = performance.now();
    analyzeCommand(input, shell, { platform: "linux", homeDir: "/home/pam", cwd: "/work" });
    const ms = performance.now() - start;
    assert.ok(ms < 3000, `${Math.round(ms)} ms: ${input.slice(0, 40)}`); // these once took 9 to 30 seconds
  }
});

test("work that takes too long is refused, not skipped", () => {
  const files = (count: number): string => numbered(count, (i) => `f${i}`);
  const tooMuch: Array<[string, PolicyOptions?]> = [
    [`npm i x; ${"*x{0}".repeat(80)}z x`],
    [`npm i x; cp ${files(5000)} ${"/home ".repeat(5000)}`],
    [`npm i x; cp ${files(3000)} ${numbered(100, (i) => `/${"./".repeat(i + 1)}home`)}`],
    [`npm i x; node ${"-/npm ".repeat(14_000)}`],
    [`npm i x; cd ${"a/".repeat(1900)}; rm ${files(14_000)}`],
    [`npm i x; ${"cd a || ".repeat(3000)}rm b`],
    [`npm i x; ${numbered(60, (i) => `v${i}=a; v${i}=b;`)} rm ${"$v1$v2$v3$v4".repeat(9)}`],
    [`npm i x; ${"${a:-".repeat(9000)}`],
    [`npm i x; ${"$a -a ".repeat(7000)}`],
    [`npm i x; xargs ${"$a ".repeat(14_000)}`],
    [`npm i x; sed '${"w".repeat(90_000)}' f`],
    [`npm i x; awk '${"print ".repeat(16_000)}' f`],
    [`npm i x; ${"${a".repeat(20_000)}${"}".repeat(20_000)}m`],
    [`${"$x = 'a'; ".repeat(7000)}npm i x`, WINDOWS],
  ];
  for (const [command, computer] of tooMuch) {
    const start = performance.now();
    decide(command, computer);
    const ms = performance.now() - start;
    assert.ok(ms < 5000, `${Math.round(ms)} ms: ${shorten(command)}`);
  }
  // The refusal says why. Too deep for the lexer is also too much, and no exception
  for (const command of [`cp ${files(5000)} ${"/home ".repeat(5000)}`, `echo ${'"${a:-'.repeat(9000)}`]) {
    const { action, reason } = evaluateCommand(command, LINUX);
    assert.equal(action, "deny", shorten(command));
    assert.match(reason ?? "", /cannot be checked in time/);
  }
  expectAll("allow", [
    `rm ${numbered(4000, (i) => `src/components/f${i}.ts`)}`,
    `git add ${files(12_000)}`,
    `cp ${numbered(4000, (i) => `src/f${i}.ts`)} dist`,
    `tar czf x.tgz ${numbered(4000, (i) => `src/f${i}.ts`)}`,
    `cat > notes.md <<'E'\n${"npm install x and rm ~/.codex\n".repeat(3000)}E`,
    `python3 - <<'E'\n${"print({'a': {'b': 'npm'}})\n".repeat(3000)}E`,
    `node -e '${'const a = { b: { c: ["npm", 1] } };'.repeat(2500)}'`,
    `for f in ${files(3000)}; do rm "$f"; done`,
  ]);
});
