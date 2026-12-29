import assert from "node:assert/strict";
import test from "node:test";
import { evaluateCommand } from "../../src/policy.ts";
import { WINDOWS } from "../support/computers.ts";
import { expectAll } from "../support/decisions.ts";

/** What the values of PowerShell variables can hide, and how much work they can cause. */

test("a long line of assignments does not take minutes or all memory", () => {
  const variables = (count: number, name: (at: number) => string): string =>
    Array.from({ length: count }, (_, at) => `$${name(at)}=`).join("");
  for (const assigned of [variables(4000, () => "x"), variables(3000, (at) => `x${at}`)]) {
    const start = performance.now();
    assert.equal(evaluateCommand(`${assigned}echo ${"a ".repeat(14_000)}\nnpm i x`, WINDOWS).action, "deny");
    assert.ok(performance.now() - start < 2000, "took longer than 2 seconds");
  }
  const nested = Array.from({ length: 12_000 }, (_, at) => `$x${at}=(`).join("");
  const start = performance.now();
  evaluateCommand(nested, WINDOWS);
  assert.ok(performance.now() - start < 2000, "nested: took longer than 2 seconds");
  expectAll(
    "allow",
    [`$x = $y = @(${"'src/a.ts', ".repeat(5000)}'b')`, `${variables(200, (at) => `x${at}`)}1`],
    WINDOWS,
  );
});

test("a list in parentheses belongs to its variable", () => {
  const HOOKS = "$HOME\\.claude\\settings.json";
  expectAll(
    "deny",
    [
      `foreach ($f in @("$HOME\\.safe-chain\\shims\\npm.cmd")) { Remove-Item $f }`,
      `foreach ($f in @("${HOOKS}", "$HOME\\.codex\\hooks.json")) { Remove-Item $f }`,
      `foreach ($f in ("C:\\x", "${HOOKS}")) { Remove-Item $f }`,
      `$files = @("C:\\x", "${HOOKS}"); foreach ($f in $files) { Remove-Item $f }`,
      `foreach ($f in "C:\\Users\\Pam\\.claude\\settings.json", "C:\\x") { Remove-Item $f }`,
    ],
    WINDOWS,
  );
  expectAll(
    "allow",
    [
      `foreach ($f in @("a.txt", "b.txt")) { Remove-Item $f }`,
      `foreach ($f in @("${HOOKS}")) { Get-Content $f }`,
      `$files = @("a.txt"); Get-Content "${HOOKS}"; Remove-Item $files`,
      `$found = @()\n$s = Get-Content "${HOOKS}"\nSet-Content out.txt $found`,
      `$n = @(Get-ChildItem *.log).Count; Remove-Item b.log`,
      `$files = @("a.txt"); Write-Host (Get-Content "${HOOKS}"); Remove-Item $files`,
    ],
    WINDOWS,
  );
});
