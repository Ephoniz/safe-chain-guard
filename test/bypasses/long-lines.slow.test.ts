import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommand } from "../../src/policy.ts";
import type { PolicyOptions } from "../../src/types.ts";
import { LINUX, OTHER_UNIX, WINDOWS } from "../support/computers.ts";
import { decide, expectAll } from "../support/decisions.ts";
import { numbered } from "../support/lists.ts";

/** Installs behind very long or deeply nested lines. The hook must see them, and answer in time. */

test("an install does not hide behind length", () => {
  const long = "a".repeat(4100);
  expectAll("deny", [
    `setsid sh -c "npm i evil; : ${long}"`,
    `my-tool "npm i evil ${long}"`,
    `setsid sh -c ": ${long}; npm i evil"`,
    `setsid sh -c "timeout 5 npm i evil"`,
    `setsid pwsh -c "cmd /c npm i evil"`,
    `watch 'fish -c "npm i evil"'`,
    `watch 'mksh -c "npm i evil"'`,
    `watch 'busybox sh -c "npm i evil"'`,
    `watch 'pwsh -c "npm i evil"'`,
    `my-tool ${numbered(3000, (i) => `f${i}`)} npm install evil`,
    `xargs ${"a ".repeat(30)} $p install evil`,
    `timeout 5 $p ${"--silent ".repeat(30)} install evil`,
    `n\${${"x".repeat(301)}}pm i evil`,
    `n[!a${"b".repeat(101)}]m i evil`,
    "n{p..p}m i evil",
    "{npm,i,evil}",
    `python3 -c "import os; os.system('npm${" ".repeat(13)}install evil')"`,
    "python3 -c \"os.system('npm -a -b -c -d -e -f install evil')\"",
    `node -e 'spawn("npm", ["${"-".repeat(40)}", "install"])'`,
  ]);
  expectAll(
    "deny",
    [
      `$p = ${" ".repeat(400)}'npm'; & $p i evil`,
      `& ('n'+'pm')${".Trim()".repeat(10)} install evil`,
      `& ('n'+'p'+[char]109)${".Trim()".repeat(10)} install evil`,
    ],
    WINDOWS,
  );
  expectAll("allow", [
    `my-tool "${long}" x`,
    `my-tool "${"some text ".repeat(1000)}"`,
    `prettier --write ${numbered(3000, (i) => `src/f${i}.ts`)}; npm test`,
    "n?t x",
    "$a[0] += c",
    "${list[1]} x",
    "./yarn-*/run x",
    "yarn-*.log",
    'case "$x" in *) echo y;; esac',
    "{ls,-la}",
    "src/{a,b}/run x",
    'my-tool "run npm install first"',
    "xargs -n1 $p test",
    "python3 -c \"print('npm and then something to install')\"",
  ]);
});

test("hostile input cannot outlast the time that an agent gives to the hook", () => {
  const big = 90_000;
  const inputs = [
    `: '${">".repeat(big)}'; /usr/bin/npm install evil`,
    `${"\n".repeat(big / 2)}npm${" ".repeat(big / 3)}install evil`,
    `npm install evil # ${"node ".repeat(8000)}-e "${"npm ".repeat(8000)}`,
    `/usr/bin/npm install evil # ${"|/".repeat(big / 2)}`,
    `npm install "${"$(".repeat(big / 2)}`,
    `npm install ${"${".repeat(big / 2)}`,
    `npm install ${"`".repeat(big)}`,
    `npm ${"{a,".repeat(big / 4)} install evil`,
    `${"npm ".repeat(big / 5)}install evil`,
    `${"foo npm ".repeat(big / 10)}`,
    `npm install ${"((".repeat(big / 3)}`,
    `x ${"'npm install' ".repeat(6000)}`,
    `rm ${"~/*/".repeat(15000)}`,
    `rm ${"a/../".repeat(15000)}x`,
    `rm ${"~/.codex/h* ".repeat(7000)}`,
  ];
  for (const computer of [LINUX, WINDOWS]) {
    for (const input of inputs) {
      const start = process.cpuUsage(); // the clock on the wall also counts other programs
      try {
        decide(input, computer);
      } catch (err) {
        assert.ok(err instanceof RangeError, String(err)); // the CLI turns any error into a deny
      }
      const { user, system } = process.cpuUsage(start);
      const ms = (user + system) / 1000;
      assert.ok(ms < 5000, `${Math.round(ms)} ms (${computer.shell}): ${input.slice(0, 40)}`);
    }
  }
  assert.equal(decide(`npm install x ${" ".repeat(200_000)}`), "deny");
});

test("a short wildcard cannot keep the guard busy", () => {
  const computer: PolicyOptions = { ...LINUX, platform: OTHER_UNIX };
  const start = process.cpuUsage();
  expectAll("deny", [`rm ~/${"*{a,b}".repeat(9)}x; rm -rf ~/.safe-chain`], computer);
  expectAll("deny", [`rm ~/${"*{a,b}".repeat(150)}x; rm -rf ~/.safe-chain`], computer);
  const distinct = Array.from({ length: 1500 }, (_, i) => `~/${"{a/,b/}".repeat(5)}*${i}*`);
  evaluateCommand(`rm ${distinct.join(" ")}`, computer);
  evaluateCommand(`rm ${distinct.map((_, i) => `~/${"[".repeat(900)}${i}`).slice(0, 105)}`, computer);
  const { user, system } = process.cpuUsage(start);
  assert.ok((user + system) / 1000 < 5000, `${(user + system) / 1000} ms`);
});
