import assert from "node:assert/strict";
import test from "node:test";
import { type Reading, readAll } from "./notation.ts";

/** How cmd.exe reads a line. notation.ts explains the short form. */

const READINGS: Reading[] = [
  ["a b", "[a] [b]"],
  ["a,b;c", "[a] [b] [c]"],
  ["a=b", "[a=b]"],
  ["= a", "[a]"],
  ["a & b", "[a] / (&) [b]"],
  ["a && b || c | d", "[a] / (&&) [b] / (||) [c] / (|) [d]"],
  ["a\nb", "[a] / (\\n) [b]"],
  ["(a) b", "(() [a] / ()) [b]"],
  ['"a b" c', "[a b]q [c]"],
  ['a"b c"d', "[ab cd]q"],
  ['"a & b', "[a & b]q"],
  ['"a\nb', "[a]q / (\\n) [b]"],
  ["a^&b", "[a&b]q"],
  ["a^", "[a]q"],
  ["a^\nb", "[ab]"],
  ["a^\r\nb", "[ab]"],
  ["@a b", "[a] [b]"],
  ["a @b", "[a] [b]"],
  ["%a% b", "[%a%]d [b]"],
  ["%a", "[%a]d"],
  ["!a! b", "[!a!]d [b]"],
  ["%%i %i %~dp0 %1", "[%%i]d [%i]d [%~dp0]d [%1]d"],
  ["a > f", "[a] >f!"],
  ["a>>f b", "[a] [b] >>f!"],
  ["a 2>f", "[a] >f!"],
  ["a2>f", "[a2] >f!"],
  ["a 2>&1", "[a] >1"],
  ["a > nul", "[a] >nul"],
  ["a < f", "[a] <f"],
  ["a >", "[a] ?redirection without a target"],
  ["'a b'", "['a] [b']"],
  ["#a", "[#a]"],
  ["$a", "[$a]"],
  ['"a\nb & c', "[a]q / (\\n) [b] / (&) [c]"],
  ["1>f a", "[a] >f!"],
  ["^", "[]q"],
  ['a "" b', "[a] []q [b]"],
  ["a%", "[a%]"],
];

test("cmd.exe reads quotes, operators, redirections and substitutions like this", () => {
  assert.deepEqual(readAll(READINGS, "cmd"), READINGS);
});
