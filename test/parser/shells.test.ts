import assert from "node:assert/strict";
import test from "node:test";
import { findShell, readShellScript } from "../../src/parser/shells.ts";
import { analyzeCommand } from "../../src/parser.ts";
import { evaluateCommand } from "../../src/policy.ts";
import type { ShellFlavor } from "../../src/types.ts";
import { LINUX } from "../support/computers.ts";
import { words } from "../support/lists.ts";
import { analyze, expectFinding, finding, firstCall } from "../support/parser.ts";

/** Shells that are started inside a command, and the script that they run. */

test("each shell takes its script in its own way", () => {
  const read = (command: string): string => {
    const { name, args } = firstCall(command);
    const shell = findShell(name, args);
    if (!shell) return "no shell";
    const { text, parameters, inFile, encoded, staysOpen } = readShellScript(shell);
    const facts = [inFile && "file", encoded && "encoded", staysOpen && "open"].filter(Boolean);
    return [shell.dialect, text ?? "-", ...parameters, ...facts].join("|");
  };
  for (const [command, expected] of [
    ["bash", "bash|-"],
    ["bash -c ls a b", "bash|ls|a|b"],
    ["bash -c", "bash|-"],
    ["bash -ec -- ls", "bash|ls"],
    ["bash -c -o pipefail ls", "bash|ls"],
    ["bash -o -c x", "bash|-|file"],
    ["bash - x", "bash|-|file"],
    ["bash --login -s", "bash|-"],
    ["fish --command ls", "bash|ls"],
    ["busybox sh -c ls", "bash|ls"],
    ["busybox ls", "no shell"],
    ["busybox", "no shell"],
    ["pwsh -c ls -a", "powershell|ls -a"],
    ["pwsh -Command:ls a", "powershell|ls a"],
    ["pwsh -noe -nop ls a", "powershell|ls a|open"],
    ["pwsh -no ls", "powershell|ls"],
    ["pwsh -ep bypass ls", "powershell|ls"],
    ["pwsh -ep:bypass ls", "powershell|ls"],
    ["pwsh -f x ls", "powershell|-|file"],
    ["pwsh -noexit ./x.ps1", "powershell|-|file|open"],
    ["pwsh -e AAAA", "powershell|-|encoded"],
    ["pwsh \u2013enc AAAA", "powershell|-|encoded"],
    ["pwsh -encodeda AAAA", "powershell|-|encoded"],
    ["pwsh -nologo", "powershell|-"],
    ["cmd /d /s /c npm i", "cmd|npm i"],
    ["cmd /s/cnpm i", "cmd|npm i"],
    ["cmd //k npm i", "cmd|npm i|open"],
    ["cmd /v:on /r npm", "cmd|npm"],
    ["cmd x /c npm", "cmd|-"],
    ["node x", "no shell"],
  ] as const) {
    assert.equal(read(command), expected, command);
  }
});

test("an install in the script of another shell is found", () => {
  for (const [command, install] of [
    ['powershell -NoProfile -Command "npm install safe-chain-test"', "npm install"],
    ['cmd /c "pip install requests"', "pip install"],
    ["bash -lc 'pnpm add zod'", "pnpm add"],
  ] as const) {
    const found = analyzeCommand(command).invocations.map((i) => `${i.tool} ${i.subcommand}`);
    assert.deepEqual(found, [install], command);
  }
});

test("the script of a shell is read, and refused when it cannot be read", () => {
  const shells = words("sh bash zsh dash ash ksh mksh fish");
  expectFinding(
    "evade",
    shells.flatMap((s) => [
      `${s} -c 'sudo npm i x'`,
      `busybox ${s} -c 'sudo npm i x'`,
      `echo npm i x | ${s}`,
    ]),
  );
  expectFinding("mixed", [
    "bash -c 'npm i x'",
    "bash -lc 'npm i x'",
    "bash -c -- 'npm i x'",
    "bash -o pipefail -c 'npm i x'",
    "bash +O extglob -c 'npm i x'",
    "bash --rcfile f -c 'npm i x'",
    "bash --init-file f -c 'npm i x'",
    "bash --norc -c 'npm i x'",
    "fish --command 'npm i x'",
    "eval 'npm i x'",
    "eval npm i x",
    "bash <<< 'npm i x'",
    "bash <<E\nnpm i x\nE",
    "powershell -c 'npm i x'",
    "pwsh 'npm i x'",
    "cmd /c 'npm i x'",
    "cmd /d /s /c npm i x",
    "cmd /k npm i x",
  ]);
  expectFinding("evade", [
    "bash -c '\"$@\"' _ npm i x",
    "bash $f npm",
    "bash -c 'x' npm",
    "eval bash -c \"'npm i $(x)'\"",
    "powershell -enc AAAA",
    "powershell -e AAAA",
    "powershell -ec AAAA",
    "powershell /enc AAAA",
    "powershell -EncodedArguments x",
  ]);
  expectFinding(
    "evade",
    ["'npm i x' | iex", "echo 'npm i x' | invoke-expression", "echo 'npm i x' | powershell"],
    "powershell",
  );
  expectFinding(
    "mixed",
    ["iex 'npm i x'", "invoke-expression 'npm i x'", "iex -Command 'npm i x'", "iex -Command:'npm i x'"],
    "powershell",
  );
  expectFinding("none", [
    "bash x.sh npm i x",
    "bash npm",
    "bash -c 'npm test'",
    "bash -c 'x' _ y",
    "bash -n x.sh",
    "eval",
    "eval ls",
    "sh ./install npm",
    "busybox ls",
    "busybox npm",
    "powershell -File a.ps1 npm i x",
    "powershell -File run npm i x",
    "powershell -f run npm i x",
    "powershell ./a.ps1 npm i x",
    "powershell -NoProfile -ExecutionPolicy Bypass -c 'npm test'",
    "ls | bash",
  ]);
  expectFinding("mixed", [
    "powershell -Command npm i x",
    "powershell -Com npm i x",
    "powershell -cwa 'npm i x'",
    "powershell -CommandWithArgs 'npm i x'",
    "powershell -Command:npm i x",
    "powershell -NoExit -c npm i x",
    "powershell -ep bypass npm i x",
    "powershell -ExecutionPolicy:Bypass npm i x",
    "powershell -w hidden npm i x",
    "powershell -wd /x npm i x",
    "powershell -v 5 npm i x",
    "powershell -NoLogo npm i x",
  ]);
  let nested = "npm i x";
  for (let i = 0; i < 3; i++) nested = `eval ${nested}`;
  assert.equal(finding(nested), "mixed");
  assert.equal(finding(`eval eval ${nested}`), "evade");
});

test("a shell that waits for input is noticed, one with a script is not", () => {
  const opens = (command: string, shell: ShellFlavor = "bash"): boolean =>
    analyze(command, shell).opensInteractiveShell;
  for (const c of [
    "bash",
    "bash -i",
    "sh -l",
    "bash --norc",
    "zsh",
    "pwsh",
    "powershell -NoLogo",
    "powershell -NoExit -c ls",
    "powershell -noe -File a.ps1",
    "cmd",
    "cmd /k ls",
    "cmd /q",
    "python",
    "python3",
    "cd a && bash",
  ])
    assert.equal(opens(c), true, c);
  for (const c of [
    "bash x.sh",
    "bash -c ls",
    "bash --version",
    "ls | bash",
    "bash < f",
    "bash <<< ls",
    "echo x | python3",
    "python3 <<< x",
    "python3 x.py",
    "python3 -V",
    "powershell -c ls",
    "powershell -NoP -c ls",
    "powershell a.ps1",
    "cmd /c ls",
    "ls",
    "busybox ls",
  ])
    assert.equal(opens(c), false, c);
});

test("a script by its full path is no option, and a shell behind || may still open", () => {
  const opensShell = (command: string): boolean | undefined =>
    evaluateCommand(command, LINUX).analysis?.opensInteractiveShell;
  for (const command of ["pwsh /tmp/x.ps1", "pwsh /x.ps1", "pwsh -NoProfile /srv/a/b.ps1 -Name x"]) {
    assert.equal(opensShell(command), false, command);
  }
  for (const command of ["false || python", "false || python3", "false || bash", "pwsh /noprofile"]) {
    assert.equal(opensShell(command), true, command);
  }
  assert.equal(opensShell("x | python"), false);
});
