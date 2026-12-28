import assert from "node:assert/strict";
import test from "node:test";
import { findHiddenInstall } from "../../src/parser/hidden-installs.ts";
import { Variables } from "../../src/parser/variables.ts";
import { WorkBudget } from "../../src/parser/work-budget.ts";
import { words } from "../support/lists.ts";
import { expectFinding, SAFE_CHAIN_FOLDERS, wordsOf } from "../support/parser.ts";

/** Installs in the arguments of another program. */

test("an install behind a program that starts others is refused, one in a text is not", () => {
  expectFinding(
    "evade",
    words(`exec setsid coproc flock xargs parallel builtin timeout chroot unshare systemd-run caffeinate start-process saps start
    invoke-command icm call su script find trap watch my-wrapper`).flatMap((w) => [
      `${w} npm install x`,
      `${w} 'npm install x'`,
      `${w} a b npm ci`,
      `${w} "bash -c 'npm i x'"`,
      `${w} -Snpm\\ i\\ x`,
    ]),
  );
  expectFinding(
    "evade",
    words(
      "exec setsid coproc flock xargs parallel builtin timeout chroot unshare systemd-run caffeinate",
    ).flatMap((w) => [`${w} $p install x`, `${w} 5 np? install x`]),
  );
  expectFinding(
    "evade",
    words("xargs parallel start-process saps start invoke-command icm call su script trap watch").flatMap(
      (w) => [`${w} npm`, `${w} npx`, `${w} bash; npm test`, `${w} pwsh; npm test`],
    ),
  );
  expectFinding(
    "evade",
    words("set-alias sal new-alias nal alias").flatMap((w) => [
      `${w} x npm`,
      `${w} x=npm`,
      `${w} npm x`,
      `${w} x 'npm i'`,
    ]),
  );
  expectFinding("none", [
    "timeout 5 npm test",
    "xargs npm test",
    "find . -name npm.md",
    "watch npm test",
    "alias ll='ls -l'",
    "alias",
    "timeout 5 $p test",
    "xargs bash",
    "start code",
    "my-wrapper npm",
    "my-wrapper $p install",
  ]);

  const printing =
    words(`echo printf write-host write-output write-verbose grep egrep fgrep rg ag ack git gh glab hub cat bat head tail less more man tldr which
    where where.exe type get-command gcm hash test [ [[ jq yq ls dir ll tree stat file wc diff cmp touch mkdir select-string sls get-content gc get-childitem gci
    get-help docker podman kubectl ssh docker-compose brew apt apt-get dnf yum pacman apk choco winget scoop nix set-content add-content code open`);
  expectFinding(
    "none",
    printing.map((p) => `${p} npm install x`),
  );
  expectFinding("evade", [`x ${"npm ".repeat(60)}`, `setsid npm $v`, "setsid npm in*"]);
});

test("the hidden install is named, and a long list of names is refused", () => {
  const budget = new WorkBudget();
  const facts = {
    folders: SAFE_CHAIN_FOLDERS,
    mentionsManager: true,
    variables: new Variables(budget),
    budget,
  };
  const hidden = (command: string): string | null => findHiddenInstall(wordsOf(command), facts);
  assert.equal(hidden("x npm --silent install y"), "npm install");
  assert.equal(hidden("x npm test, pip install y"), "pip install");
  assert.equal(hidden("x npm $v"), "npm $v");
  assert.equal(hidden("x 'sudo sh -c \"npm i y\"'"), "npm i");
  assert.equal(hidden("x npm test"), null);
  assert.equal(hidden(`x ${"npm a ".repeat(40)}`), null);
  assert.equal(hidden(`x ${"npm a ".repeat(41)}`), "npm");
  assert.equal(hidden(`x ${"a ".repeat(3000)} npm test`), null);
});
