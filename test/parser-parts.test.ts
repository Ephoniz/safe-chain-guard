import assert from "node:assert/strict";
import test from "node:test";
import { type Dialect, lex, type Word } from "../src/lexer.ts";
import { couldBeManager } from "../src/parser/computed-names.ts";
import { Findings } from "../src/parser/findings.ts";
import { findHiddenInstall } from "../src/parser/hidden-installs.ts";
import { findNodeEntryPoint, findPythonTarget } from "../src/parser/interpreters.ts";
import { withoutTrailingSlashes } from "../src/parser/names.ts";
import { type ProgramCall, readCall } from "../src/parser/program-call.ts";
import { isSafeChainProgram, isShimPath } from "../src/parser/safe-chain-folders.ts";
import { findShell, readShellScript } from "../src/parser/shells.ts";
import { Variables } from "../src/parser/variables.ts";
import { WorkBudget } from "../src/parser/work-budget.ts";
import { analyzeCommand } from "../src/parser.ts";
import type { ShellFlavor } from "../src/types.ts";

/** The parts of the parser one by one. What they decide together is in test/commands.test.ts. */

const FOLDERS = {
  homeDir: "/home/pam",
  binDir: "/home/pam/.safe-chain/bin",
  shimsDir: "/home/pam/.safe-chain/shims",
  posixShimsDir: "C:\\Users\\Pam\\.safe-chain\\posix-shims\\",
};

function firstCall(command: string, dialect: Dialect = "bash"): ProgramCall {
  const [segment] = lex(command, dialect).segments;
  assert.ok(segment, command);
  return readCall(segment, dialect, FOLDERS);
}
const wordsOf = (command: string): Word[] => lex(command, "bash").segments.flatMap((s) => s.words);

test("the program of a segment, and what stands before it", () => {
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

test("what Python and Node start", () => {
  const python = (args: string): unknown => findPythonTarget(args.split(" ").filter(Boolean));
  assert.deepEqual(python("-W ignore -Im pip install x"), { module: "pip", args: ["install", "x"] });
  assert.deepEqual(python("-mpip install"), { module: "pip", args: ["install"] });
  assert.deepEqual(python("-m"), { module: "", args: [] });
  assert.deepEqual(python("-u x.py -m pip"), { script: "x.py", args: ["-m", "pip"] });
  assert.equal(python("-c x -m pip"), null);
  assert.equal(python("-V"), null);
  assert.equal(python(""), null);

  const node = (args: string): string | undefined =>
    findNodeEntryPoint(args.split(" "), new WorkBudget())?.tool;
  assert.equal(node("/x/npm-cli.js i"), "npm");
  assert.equal(node("-r a --x /x/yarn.js"), "yarn");
  assert.equal(node("/x/corepack.js"), "npm");
  assert.equal(node("/x/npm test"), undefined);
  assert.equal(node("a.js /x/npm i"), undefined);
  assert.equal(node("npm i"), undefined);
});

test("Safe Chain's own programs are known by their folder", () => {
  for (const file of ["/home/pam/.safe-chain/shims/npm", "~/.safe-chain/shims/npm"]) {
    assert.equal(isShimPath(file, FOLDERS), true, file);
  }
  for (const file of [
    "c:/users/pam/.safe-chain/posix-shims/npm",
    "/c/Users/Pam/.safe-chain/posix-shims/npm",
  ]) {
    assert.equal(isShimPath(file, FOLDERS), true, file);
  }
  for (const file of [
    "/home/pam/.safe-chain/bin/npm",
    "/home/pam/.safe-chain/shims/x/npm",
    "/home/pam/.safe-chain/shims/../shims/npm",
    "/x/.safe-chain/shims/npm",
    "npm",
  ]) {
    assert.equal(isShimPath(file, FOLDERS), false, file);
  }
  // Without an installation the default folder counts, but only as a full path
  assert.equal(isShimPath("/usr/x/.safe-chain/shims/npm", { homeDir: "/home/pam" }), true);
  assert.equal(isShimPath("x/.safe-chain/shims/npm", { homeDir: "/home/pam" }), false);
  assert.equal(isShimPath("/usr/x/safe-chain/shims/npm", { homeDir: "/home/pam", shimsDir: "" }), false);

  assert.equal(isSafeChainProgram("Safe-Chain.exe", FOLDERS), true);
  assert.equal(isSafeChainProgram("/home/pam/.safe-chain/bin/safe-chain", FOLDERS), true);
  assert.equal(isSafeChainProgram("/home/pam/.safe-chain/bin/other", FOLDERS), false);
  assert.equal(isSafeChainProgram("./safe-chain", FOLDERS), false);

  assert.equal(withoutTrailingSlashes("a/b\\//"), "a/b");
  assert.equal(withoutTrailingSlashes("//"), "");
  assert.equal(withoutTrailingSlashes("a"), "a");
});

test("variables remember what matters for a later install", () => {
  const read = (command: string, dialect?: Dialect): Array<string | boolean | null> => {
    const variables = new Variables(new WorkBudget());
    variables.note(firstCall(command, dialect));
    return [variables.firstUnsafe, variables.changesPath, variables.holdsManager];
  };
  assert.deepEqual(read("A=1 npm"), [null, false, false]);
  assert.deepEqual(read("p=npm"), [null, false, true]);
  assert.deepEqual(read("export A=1 PATH=x"), [null, true, false]);
  assert.deepEqual(read("export HTTPS_PROXY=x HTTP_PROXY=y"), ["HTTPS_PROXY", false, false]);
  assert.deepEqual(read("echo HTTPS_PROXY=x"), [null, false, false]);
  assert.deepEqual(read("$env:HTTPS_PROXY = 'npm'", "powershell"), ["HTTPS_PROXY", false, true]);
  assert.deepEqual(read("si env:Path npm", "powershell"), [null, true, true]);
  assert.deepEqual(read("si x npm", "powershell"), [null, false, false]);
});

test("a hidden install, and a program name that may be a package manager", () => {
  const budget = new WorkBudget();
  const facts = { folders: FOLDERS, mentionsManager: true, variables: new Variables(budget), budget };
  const hidden = (command: string): string | null => findHiddenInstall(wordsOf(command), facts);
  assert.equal(hidden("x npm --silent install y"), "npm install");
  assert.equal(hidden("x npm test, pip install y"), "pip install");
  assert.equal(hidden("x npm $v"), "npm $v");
  assert.equal(hidden("x 'sudo sh -c \"npm i y\"'"), "npm i");
  assert.equal(hidden("x npm test"), null);
  assert.equal(hidden(`x ${"npm a ".repeat(40)}`), null);
  assert.equal(hidden(`x ${"npm a ".repeat(41)}`), "npm");
  assert.equal(hidden(`x ${"a ".repeat(3000)} npm test`), null);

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

test("findings: what else happens decides how an install may run", () => {
  const read = (note: (findings: Findings) => void): boolean[] => {
    const findings = new Findings();
    findings.invocations.push({
      tool: "npm",
      actualBinary: "npm",
      rawExecutable: "npm",
      subcommand: "i",
      segment: "npm i x",
      isExplicitBypass: false,
    });
    note(findings);
    const { isPurePackageCommand, isPureWithSafeOutputPipe, isSimpleInstall } = findings.toAnalysis();
    return [isPurePackageCommand, isPureWithSafeOutputPipe, isSimpleInstall];
  };
  assert.deepEqual(
    read(() => {}),
    [true, true, true],
  );
  assert.deepEqual(
    read((f) => f.noteNotPlain()),
    [true, true, false],
  );
  assert.deepEqual(
    read((f) => f.noteOutputUse()),
    [false, true, true],
  );
  assert.deepEqual(
    read((f) => f.noteOtherProgram()),
    [false, false, false],
  );
  assert.deepEqual(
    read((f) => f.refuse("why")),
    [false, false, false],
  );
  assert.deepEqual(new Findings().toAnalysis().isSimpleInstall, false);
});

test("arguments that only look like a program that changes files", () => {
  const tampers = (command: string, shell: ShellFlavor, platform: NodeJS.Platform): boolean =>
    analyzeCommand(command, shell, {
      platform,
      homeDir: "/home/pam",
      cwd: "/work",
      guardRootDir: "/opt/guard",
    }).tamperingReasons.length > 0;
  for (const name of ["install", "patch", "link", "sc", "si", "ac", "ni", "sed"]) {
    assert.equal(tampers(`make ${name} /opt/guard/x`, "bash", "linux"), false, name);
  }
  assert.equal(tampers("make touch /opt/guard/x", "bash", "linux"), true);
  assert.equal(tampers("make \\\\srv\\share\\x", "powershell", "win32"), false);
  assert.equal(tampers("rm \\\\srv\\share\\x", "powershell", "win32"), true);
});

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
    assert.ok(ms < 3000, `${Math.round(ms)} ms: ${input.slice(0, 40)}`); // before: 9 to 30 seconds
  }
});
