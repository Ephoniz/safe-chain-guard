import assert from "node:assert/strict";
import test from "node:test";
import { couldBeManager } from "../../src/parser/computed-names.ts";
import { Variables } from "../../src/parser/variables.ts";
import { WorkBudget } from "../../src/parser/work-budget.ts";
import { expectFinding, SAFE_CHAIN_FOLDERS, wordsOf } from "../support/parser.ts";

/** Program names that are only known when the shell runs the command: `$p`, `np?`, `n''pm`. */

test("a computed program name is refused when it could be a package manager", () => {
  expectFinding("evade", [
    "$p install x",
    "$p ci",
    "$p dlx x",
    "$p clean-install",
    '"$p" npm',
    "p=npm; $p x",
    "export p=npm; $p x",
    "declare p=npm; $p x",
    "local p=npm; $p x",
    "readonly p=npm; $p x",
    "typeset p=npm; $p x",
    "env p=npm; $p x",
    "np? i x",
    "np[m] i x",
    "n*m i x",
    "{npm,i,x}",
    "{npm,test}",
    "n${E}pm i x",
    "n$(true)pm i x",
    "n`true`pm i x",
    "${a:-npm} i x",
    "${a-npm} i x",
    "${a+npm} i x",
    "n''pm i x",
    '"n"pm i x',
    "n\\pm i x",
    "pyth''on -m pip",
    "npm $v x",
    "npm i$v x",
    "npm in?tall x",
    "p=$(npm i x); $p",
    "npm i $(cat x)",
    "npm() { x; }; npm i y",
    "safe-chain() { :; }; npm i y",
  ]);
  expectFinding("none", [
    "$p test",
    "$p",
    '"$EDITOR" a.txt',
    "p=1; $p x",
    "ls*",
    "l? -a",
    "p=npm; echo $p",
    "npm test $v",
    "npm run $v",
    "f() { x; }; f",
  ]);
  expectFinding(
    "evade",
    [
      "& ('n'+'pm') install x",
      "& $p install x",
      "& (gcm npm) test",
      "$p = 'npm'; & $p x",
      "$env:P = 'npm'; & $env:P x",
    ],
    "powershell",
  );
  expectFinding(
    "none",
    ["& (gcm git) status", "& $p test", "$x", "'npm install'", "'npm' | Out-File x", "$p = 1; & $p x"],
    "powershell",
  );
});

test("a wildcard or variable could be a package manager, depending on its letters and arguments", () => {
  const budget = new WorkBudget();
  const facts = {
    folders: SAFE_CHAIN_FOLDERS,
    mentionsManager: true,
    variables: new Variables(budget),
    budget,
  };
  const possible = (program: string, ...args: string[]): boolean => {
    const [word] = wordsOf(program);
    assert.ok(word, program);
    return couldBeManager(word, args, facts);
  };
  assert.equal(possible("n?m", "x"), true);
  assert.equal(possible("n**m", "x"), true);
  assert.equal(possible("n?m"), false);
  assert.equal(possible("g?t", "x"), false);
  assert.equal(possible("$p", "CI"), true);
  assert.equal(possible("$p", "test"), false);
  assert.equal(possible("${p:-npm}"), true);
  facts.variables.holdsManager = true;
  assert.equal(possible("$p", "test"), true);
});
