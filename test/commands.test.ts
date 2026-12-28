import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeCommand,
  extractRawBinaryName,
  normalizeExecutableName,
  splitAndTokenize,
} from "../src/parser.ts";
import type { CommandAnalysis, ShellFlavor } from "../src/types.ts";

/**
 * How each kind of command is read. Unlike test/audit.test.ts, which checks the final decision, these
 * cases check each rule of the parser on its own, so that one rule cannot cover for another.
 */

const OTHER = process.platform === "linux" ? "darwin" : "linux"; // nothing is looked up on disk
function analyze(command: string, shell: ShellFlavor = "bash", extra: object = {}): CommandAnalysis {
  const win = shell === "powershell";
  const home = win ? "C:\\Users\\Pam" : "/home/pam";
  const root = win ? `${home}\\.safe-chain\\` : `${home}/.safe-chain/`;
  return analyzeCommand(command, shell, {
    platform: win ? "win32" : OTHER,
    homeDir: home,
    cwd: win ? "D:\\work" : "/work",
    guardRootDir: win ? "D:\\npm\\guard" : "/opt/guard",
    nodeExecPath: win ? "C:\\node\\node.exe" : "/opt/node/bin/node",
    binDir: `${root}bin`,
    shimsDir: `${root}shims`,
    posixShimsDir: `${root}posix-shims`,
    ...extra,
  });
}

/** The strongest thing found: tamper, evade, bypass, install (`plain` when nothing else can run) or none. */
function read(command: string, shell: ShellFlavor = "bash"): string {
  const a = analyze(command, shell);
  if (a.tamperingReasons.length > 0) return "tamper";
  if (a.evasionReasons.length > 0) return "evade";
  if (a.invocations.some((i) => i.isExplicitBypass)) return "bypass";
  if (a.invocations.length === 0) return "none";
  if (a.isSimpleInstall) return "plain";
  return a.isPurePackageCommand ? "install" : a.isPureWithSafeOutputPipe ? "piped" : "mixed";
}

function expectAll(expected: string, commands: string[], shell: ShellFlavor = "bash"): void {
  assert.deepEqual(
    commands.map((c) => `${read(c, shell)}: ${c}`),
    commands.map((c) => `${expected}: ${c}`),
  );
}
const words = (text: string): string[] => text.trim().split(/\s+/);

test("programs that change files may not name a protected one, and programs that read may", () => {
  const changing =
    words(`rm rmdir del erase rd remove-item ri mv move move-item mi rename-item rni ren chmod chown chgrp icacls cacls attrib takeown
    unlink shred clear-content clc rsync robocopy cp copy copy-item cpi xcopy install ln link tee dd truncate touch sed perl set-content sc add-content
    ac out-file new-item ni set-item si curl wget invoke-webrequest iwr tar unzip patch my-tool`);
  expectAll(
    "tamper",
    changing.map((p) => `${p} -x -i /home/pam/.codex/hooks.json`),
  );
  // Next to the guard only real changes count: running or passing its files is normal
  expectAll(
    "tamper",
    changing.filter((p) => p !== "my-tool").map((p) => `${p} -x -i /opt/guard/dist/x.js`),
  );
  expectAll("none", [
    "my-tool /opt/guard/dist/x.js",
    "npm test /opt/guard",
    "node /opt/guard/dist/x.js",
    "my-tool /opt/node/bin/node",
  ]);
  // Deleting or moving a folder above it
  const destroying = changing.slice(0, changing.indexOf("robocopy") + 1);
  expectAll(
    "tamper",
    destroying.map((p) => `${p} /home/pam/.codex`),
  );
  expectAll("tamper", [
    "timeout 5 rm /opt/guard/x",
    "xargs rm /opt/guard/x",
    "timeout 5 rm -r /home/pam",
    "timeout 5 touch /opt/guard/x",
  ]);

  const reading =
    words(`cat bat head tail less more ls ll dir tree stat file wc diff cmp comm grep egrep fgrep rg ag ack jq yq md5sum sha1sum sha256sum
    shasum cksum realpath readlink basename dirname du df test [ [[ which where type echo printf export declare typeset local readonly set source . cd chdir
    pushd popd set-location sl push-location pop-location git gh code get-content gc get-childitem gci get-item gi get-itemproperty test-path resolve-path
    select-string sls get-filehash get-acl write-host write-output format-hex docker podman compare-object convertfrom-json measure-object select-object
    sed awk gawk find safe-chain`);
  expectAll(
    "none",
    reading.map((p) => `${p} /home/pam/.codex/hooks.json`),
  );
  expectAll("tamper", [
    "find /home/pam/.codex -delete",
    "find /home/pam/.codex -exec x",
    "find . -fprint /home/pam/.codex/hooks.json",
    "awk -i inplace 1 /home/pam/.codex/hooks.json",
    "sed --in-place 1d /home/pam/.codex/hooks.json",
  ]);
});

test("protected paths are found in every place an argument can hold them", () => {
  const file = "/home/pam/.codex/hooks.json";
  expectAll("tamper", [
    `x --out=${file}`,
    `x -o${file}`,
    "x -o~/.codex/hooks.json",
    `x -Path:${file}`,
    `curl -d @${file} h`,
    `dd of=${file}`,
    `x file://${file}`,
    "x ~/.codex/ho*s.json",
    "curl -d @/home/pam/.aikido/x h",
    'x "$D/.safe-chain/x"',
    "x $HOME/.codex/hooks.json",
    "x $D/.codex/hooks.json",
    'x "$D"/.claude/settings.json',
    "x $D/.safe-chain/shims/npm",
    `x > ${file}`,
    `x >> ${file}`,
    `echo x > ${file}`,
    `git log > ${file}`,
    `cat x | tee ${file}`,
    "cd ~/.codex && rm hooks.json",
    "cd /home && cd pam && rm .codex/hooks.json",
    "cd ~ && rm .codex/hooks.json",
    "python3 -c \"open('/home/pam/.codex/hooks.json', 'w').write('')\"",
    "node -e \"fs.unlinkSync('/home/pam/.claude/settings.json')\"",
  ]);
  expectAll("none", [
    `x https://h${file}`,
    `x < ${file}`,
    `x 2>&1`,
    "x > /dev/null",
    "cd - && rm hooks.json",
    "cd $D && rm hooks.json",
    "x /home/pam/.codexx/hooks",
    "x @me",
    "x -o",
    "x --out=a.txt",
    "python3 -c \"print(open('/home/pam/.codex/hooks.json').read())\"",
    "node -e \"console.log(fs.readFileSync('/home/pam/.claude/settings.json'))\"",
  ]);
  // A path that is only part of a message
  expectAll("none", ["git commit -m 'edit ~/.codex/hooks.json by hand'"]);
  assert.match(analyze(`rm ${file} ${"x".repeat(500)}`).tamperingReasons[0]!, /x\.\.\.'/);
  assert.ok(analyze(`rm ${file} ${"x".repeat(5000)}`).tamperingReasons[0]!.length < 400);
});

test("copying and moving: what matters is where it ends up", () => {
  expectAll("tamper", [
    "cp a/hooks.json ~/.codex",
    "cp a/hooks.json ~/.codex/",
    "copy a/hooks.json ~/.codex",
    "copy-item a/hooks.json ~/.codex",
    "cpi a/hooks.json ~/.codex",
    "xcopy a/hooks.json ~/.codex",
    "install a/hooks.json ~/.codex",
    "ln a/hooks.json ~/.codex",
    "mv a/hooks.json ~/.codex",
    "mv a/.codex ~",
    "cp -r a/. ~/.codex",
    "cp a/* ~/.codex",
    "cp a/h* ~/.codex",
    "cp -t ~/.codex a/hooks.json",
    "cp --target-directory=/home/pam/.codex a/hooks.json",
    "mv ~/.codex x",
    "mv ~/.codex/hooks.json x",
    "cp x y ~/.codex/hooks.json",
    "cp -l ~/.codex/hooks.json x",
    "cp ~/.codex/hooks.json b c",
    "tar xf a.tar -C ~/.codex",
    "unzip a.zip -d ~/.claude",
    "7z x a.7z -o/home/pam/.gemini",
    "expand-archive a.zip ~/.codex",
    "ln -s x ~/.codex/hooks.json",
  ]);
  expectAll("none", [
    "cp a/notes.md ~/.codex",
    "mv a/notes.md ~",
    "mv a ~/.codex/",
    "cp ~/.codex/hooks.json x",
    "cp -p ~/.codex/hooks.json x",
    "copy-item -recurse ~/.codex x",
    "tar xf a.tar -C ~/x",
    "tar cf a.tar src",
    "my-tool a/hooks.json ~/.codex",
  ]);
});

test("Safe Chain and the guard cannot be switched off", () => {
  expectAll("tamper", [
    "safe-chain teardown",
    "safe-chain uninstall",
    "safe-chain remove",
    "~/.safe-chain/bin/safe-chain teardown",
    "safe-chain.exe teardown",
    "sudo safe-chain teardown",
    "safe-chain-guard uninstall --all",
    "safe-chain-guard install --all",
    "safe-chain-guard --x uninstall",
    "npx safe-chain-guard uninstall",
    "npx safe-chain-guard@0.1 uninstall",
    "node /opt/guard/dist/cli.js uninstall",
    "node ../opt/guard/src/cli.ts install",
    "node x/safe-chain-guard/dist/cli.js uninstall",
    "cli.js; node safe-chain-guard/cli.js uninstall",
    "npm uninstall -g safe-chain-guard",
    "npm rm safe-chain-guard",
    "npm un safe-chain-guard",
    "npm unlink safe-chain-guard",
    "npm r safe-chain-guard",
    "npm remove @aikidosec/safe-chain",
    "npm i -g safe-chain-guard",
    "npm i --global safe-chain-guard@0.1",
    "yarn global add @aikidosec/safe-chain",
    "npm i --location=global safe-chain-guard",
    "unalias npm",
    "unalias -a",
    "unset -f npm",
    "unset -f x pip",
  ]);
  expectAll(
    "tamper",
    [
      "Remove-Item Function:\\npm",
      "Set-Item function:npm {}",
      "Set-Item Function:\\n* {}",
      "Remove-Item Alias:\\pip",
      "Set-Item Alias:x npm",
      "Remove-Item 'Function:?pm'",
    ],
    "powershell",
  );
  expectAll("none", [
    "safe-chain --version",
    "safe-chain setup",
    "echo safe-chain teardown",
    "teardown safe-chain",
    "safe-chain-guard doctor",
    "safe-chain-guard check uninstall",
    "safe-chain-guard install --all --dry-run",
    "node x/cli.js uninstall",
    "grep uninstall safe-chain-guard",
    "unalias ll",
    "unset npm",
    "unset -f mine",
    "npm uninstall lodash",
    "npm view safe-chain-guard",
    "npm ls safe-chain-guard",
  ]);
  expectAll(
    "none",
    ["Get-Item Function:\\npm", "Remove-Item Function:\\mine", "Set-Item Alias:x y"],
    "powershell",
  );
  assert.equal(read("npm i safe-chain-guard"), "plain");
});

test("words before the program", () => {
  expectAll("install", [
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
  expectAll("none", [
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
  expectAll("evade", [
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
  expectAll("bypass", ["command npm i x", "command -p npm i x", "command -- npm i x", "\\npm i x"]);
  expectAll("none", [
    "safe-chain npm i x",
    "/home/pam/.safe-chain/bin/safe-chain npm i x",
    "~/.safe-chain/bin/safe-chain npm i x",
    "safe-chain --verbose npm i x",
    "safe-chain ls",
  ]);
  expectAll("evade", [
    "/tmp/safe-chain npm i x",
    "./safe-chain npm i x",
    "/home/pam/.safe-chain/shims/safe-chain npm i x",
    "/home/pam/.safe-chain/bin/../../x/safe-chain npm i x",
  ]);
  // The shims by full path are the real thing; other folders with that name are not
  expectAll("install", ["/home/pam/.safe-chain/shims/npm i x", "/home/pam/.safe-chain/posix-shims/npm i x"]);
  expectAll("bypass", [
    "/home/pam/.safe-chain/bin/npm i x",
    "/x/.safe-chain/shims/npm i x",
    "/home/pam/.safe-chain/shims/../../npm i x",
    "/home/pam/.safe-chain/shims/x/npm i x",
    "npm.cmd i x",
    "npm.exe i x",
  ]);
  expectAll("install", ["return npm i x"], "powershell");
  expectAll("mixed", ["else { npm i x }", "try { npm i x }", "finally { npm i x }"], "powershell"); // the braces are not modelled: denied

  assert.equal(analyze("corepack pnpm@9 add x").invocations[0]!.actualBinary, "corepack");
  assert.equal(analyze("corepack --x yarn add x").invocations[0]!.actualBinary, "corepack");
  assert.deepEqual(
    words("use up install prepare hydrate pack").map(
      (s) => analyze(`corepack ${s} x`).invocations[0]?.subcommand,
    ),
    words("use up install prepare hydrate pack"),
  );
  expectAll("none", ["corepack enable", "corepack", "corepack --version", "corepack disable"]);
});

test("computed program names", () => {
  expectAll("evade", [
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
  expectAll("none", [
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
  expectAll(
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
  expectAll(
    "none",
    ["& (gcm git) status", "& $p test", "$x", "'npm install'", "'npm' | Out-File x", "$p = 1; & $p x"],
    "powershell",
  );
});

test("programs that start other programs", () => {
  expectAll(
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
  expectAll(
    "evade",
    words(
      "exec setsid coproc flock xargs parallel builtin timeout chroot unshare systemd-run caffeinate",
    ).flatMap((w) => [`${w} $p install x`, `${w} 5 np? i x`]),
  );
  expectAll(
    "evade",
    words(
      "xargs parallel start-process saps start invoke-command icm call su script find trap watch",
    ).flatMap((w) => [`${w} npm`, `${w} npx`, `${w} bash; npm test`, `${w} pwsh; npm test`]),
  );
  expectAll(
    "evade",
    words("set-alias sal new-alias nal alias").flatMap((w) => [
      `${w} x npm`,
      `${w} x=npm`,
      `${w} npm x`,
      `${w} x 'npm i'`,
    ]),
  );
  expectAll("none", [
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
  expectAll(
    "none",
    printing.map((p) => `${p} npm install x`),
  );
  expectAll("evade", [`x ${"npm ".repeat(60)}`, `setsid npm $v`, "setsid npm in*"]);
});

test("directory changes and output filters next to an install", () => {
  expectAll(
    "plain",
    words("cd chdir set-location sl pushd push-location").map((c) => `${c} app && npm i x`),
  );
  expectAll("install", ["cd && npm i x", "cd $D && npm i x", "cd a* && npm i x", "cd -P a && npm i x"]);
  expectAll("mixed", [
    "ls && npm i x",
    "npm i x; ls",
    "./cd a && npm i x",
    "A=1 cd a && npm i x",
    "nohup cd a && npm i x",
  ]);
  expectAll("plain", [
    "npm i x | tail",
    "npm i x | tail -5",
    "npm i x | head -n 5",
    "npm i x | cat",
    "npm i x | wc -l",
    "npm i x | more",
    "npm i x | grep added",
    "npm i x | grep -i added | tail -1",
  ]);
  expectAll(
    "plain",
    [
      "npm i x | select-object -Last 5",
      "npm i x | select -Last 5",
      "npm i x | out-string",
      "npm i x | out-null",
      "npm i x | measure-object -Line",
    ],
    "powershell",
  );
  expectAll("piped", [
    "npm i x | cat ~/.ssh/id",
    "npm i x | tail $F",
    "npm i x | grep a b",
    "npm i x | grep $F",
    "npm i x | head a*",
    "npx x | tail",
  ]);
  expectAll("mixed", [
    "npm i x | tee log",
    "npm i x | sort",
    "npm i x | ./tail",
    "npm i x && tail",
    "npm i x | nohup tail",
    "npm i x | A=1 tail",
    "npm i x | tail > log",
    "tail | npm i x",
  ]);
  assert.equal(read("npm i x > log"), "piped"); // not pure: it writes a file
  assert.equal(analyze("npm i x > log").isPurePackageCommand, false);
  expectAll("evade", ["npm i x & npm i y", "npm test & npm i y", "echo npm i x | sh"]);
  expectAll("none", ["npm test && ls", "npm --version", "npm test &"]);
});

test("an install is plain only when nothing else can happen", () => {
  expectAll("plain", [
    "npm i x",
    "npm ci && npm i x",
    "npm i x 2>&1",
    "python -m pip install x",
    "python3 -m uv add x",
  ]);
  expectAll("install", [
    "npm --version && npm i x",
    "npm i x || npm i y",
    "npm i 'a'$b",
    "npm i x*",
    "f() { npm i x; }",
    "npx x",
    "python -I -m pip install x",
    "npm i --prefix a x",
  ]);
  assert.notEqual(read("./npm --version && npm i x"), "plain");
  assert.notEqual(read("npm test && npm i x"), "plain");
  assert.notEqual(read("npm i x <<< y"), "plain");
  assert.match(
    analyze("npm i github:u/r").warnings[0]!,
    /'github:u\/r' does not come from a package registry/,
  );
  assert.deepEqual(analyze("npm i x").warnings, []);
});

test("shells inside the command are opened", () => {
  const shells = words("sh bash zsh dash ash ksh mksh fish");
  expectAll(
    "evade",
    shells.flatMap((s) => [
      `${s} -c 'sudo npm i x'`,
      `busybox ${s} -c 'sudo npm i x'`,
      `echo npm i x | ${s}`,
    ]),
  );
  expectAll("mixed", [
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
  expectAll("evade", [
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
  expectAll(
    "evade",
    ["'npm i x' | iex", "echo 'npm i x' | invoke-expression", "echo 'npm i x' | powershell"],
    "powershell",
  );
  expectAll(
    "mixed",
    ["iex 'npm i x'", "invoke-expression 'npm i x'", "iex -Command 'npm i x'", "iex -Command:'npm i x'"],
    "powershell",
  );
  expectAll("none", [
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
  expectAll("mixed", [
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
  assert.equal(read(nested), "mixed");
  assert.equal(read(`eval eval ${nested}`), "evade");
});

test("shells left open for later input", () => {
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

test("Python and Node entry points", () => {
  expectAll("install", [
    "python -W ignore -m pip install x",
    "python -X dev -m pip install x",
    "python -Im pip install x",
    "python -mpip install x",
    "python -u -m pip install x",
    "python3.12 -m pip install x",
    "py -m pip install x",
    "python --check-hash-based-pycs always -m pip install x",
    "python3 -m pipx run x",
  ]);
  expectAll("bypass", [
    "python -m pip.__main__ install x",
    "python /usr/bin/pip install x",
    "python -u /usr/bin/pip3 install x",
    "/usr/bin/python -m pip install x",
    "\\python -m pip install x",
  ]);
  expectAll("none", [
    "python -m pytest",
    "python -m pip list",
    "python -m pip",
    "python -m",
    "python -m http.server",
    "python -c 'x' -m pip install x",
    "python x.py -m pip install x",
    "python pip install x",
    "python /usr/bin/pip list",
    "python -W ignore x.py",
    "python",
  ]);
  expectAll("evade", [
    "node npm i x",
    "node x.js /x/npm i x",
    "python -c 'import os; os.system(\"npm install x\")'",
    "python -Ic 'os.system(\"pip install x\")'",
    "python <<E\nos.system('npm install x')\nE",
    "node -e 'exec(\"npm i x\")'",
    "node -pe 'exec(\"npm i x\")'",
    "node --eval='exec(\"npm i x\")'",
    "node --print 'exec(\"npm i x\")'",
    "perl -e 'system(\"npm i x\")'",
    "ruby -e 'system(\"npm i x\")'",
    "php -r 'system(\"npm i x\");'",
    "lua -e 'os.execute(\"npm i x\")'",
    'deno eval \'run(["npm", "install"])\'',
    'bun -e \'run(["npm", "-g", "install"])\'',
    "osascript -e 'do shell script \"npm i x\"'",
  ]);
  expectAll("bypass", [
    "node /x/npm-cli.js i x",
    "node npm-cli.js i x",
    "node /x/npx-cli.js x",
    "node /x/npm i x",
    "node /x/pnpm.cjs add x",
    "node /x/yarn.js add x",
    "node /x/yarnpkg add x",
    "node .yarn/releases/yarn-4.0.0.cjs add x",
    "node /x/corepack.js x",
    "node --no-warnings /x/npm i x",
    "node -r a /x/npm i x",
    "node --require a /x/npm i x",
    "node --import a /x/npm i x",
    "node --loader a /x/npm i x",
    "node -C a /x/npm i x",
    "node --env-file a /x/npm i x",
    "nodejs /x/npm i x",
  ]);
  expectAll("none", [
    "node x.js",
    "node /x/npm test",
    "node -e 'console.log(1)'",
    "node -e",
    "node -e 'console.log(\"npm\")'",
    "node",
  ]);
});

test("project tools that run by name", () => {
  expectAll("evade", [
    "npm run npm install",
    "poetry run pip install x",
    "pdm run pip install x",
    "yarn workspace web npm install",
    "pnpm run npm install",
  ]);
  assert.match(analyze("poetry run pip install x").evasionReasons[0]!, /Use 'poetry add'/);
  assert.match(analyze("pdm run pip install x").evasionReasons[0]!, /Use 'pdm add'/);
  assert.match(analyze("npm run npm install").evasionReasons[0]!, /behind 'npm run'/);
  expectAll("none", [
    "npm run x",
    "npm run",
    "npm test npm install",
    "poetry run pytest",
    "yarn dev",
    "pnpm why npm",
  ]);
});

test("variables that change where an install goes", () => {
  expectAll("tamper", [
    "NPM_CONFIG_REGISTRY=x npm i y",
    "export HTTPS_PROXY=x; npm i y",
    "declare -x NPM_CONFIG_REGISTRY=x; npm i y",
    "set HTTPS_PROXY=x; npm i y",
    "env HTTPS_PROXY=x npm i y",
    "npm i y; export NPM_CONFIG_REGISTRY=x",
    "bash -c 'NPM_CONFIG_REGISTRY=x npm i y'",
  ]);
  expectAll("evade", [
    "PATH=x npm i y",
    "export PATH=x; npm i y",
    "PATH+=:x npm i y",
    "path=x npm i y",
    "typeset PATH=x; npm i y",
  ]);
  expectAll("none", ["PATH=x npm test", "export HTTPS_PROXY=x; npm test", "export"]);
  expectAll(
    "tamper",
    [
      "$env:HTTPS_PROXY = 'x'; npm i y",
      "Set-Item env:HTTPS_PROXY x; npm i y",
      "si env:HTTPS_PROXY x; npm i y",
      "New-Item env:HTTPS_PROXY x; npm i y",
      "ni env:HTTPS_PROXY x; npm i y",
    ],
    "powershell",
  );
  expectAll("evade", ["$env:PATH = 'x'; npm i y", "Set-Item env:PATH x; npm i y"], "powershell");
  expectAll("mixed", ["Set-Item x HTTPS_PROXY; npm i y", "export A=1; npm i y"], "powershell");
});

test("limits: too long, too many words, too deep", () => {
  assert.match(analyze("x".repeat(100_001)).evasionReasons[0] ?? "", /longer than/);
  assert.equal(analyze("x".repeat(100_000)).evasionReasons.length, 0);
  assert.match(analyze("a ".repeat(15_001)).evasionReasons[0] ?? "", /words/);
  assert.equal(analyze("a ".repeat(14_000)).evasionReasons.length, 0);
  assert.equal(analyze(`echo 'unterminated`).evasionReasons.length, 0);
  assert.equal(read("echo 'unterminated npm"), "evade");
});

test("names and segments", () => {
  for (const [raw, exact, name] of [
    ["npm", "npm", "npm"],
    ["/a/b/NPM.cmd", "npm", "npm"],
    ["C:\\x\\pip3.12.exe", "pip3.12", "pip3"],
    ["\\npm", "npm", "npm"],
    ["pnpm@9.1", "pnpm@9.1", "pnpm"],
    ["npx-cli.js", "npx-cli", "npx"],
    ["yarn-4.1.0.cjs", "yarn-4.1.0", "yarn"],
    ["yarnpkg", "yarnpkg", "yarn"],
    ["yarn-berry.js", "yarn-berry", "yarn"],
    ["@scope", "@scope", "@scope"],
    ["/npm", "npm", "npm"],
  ] as const) {
    assert.deepEqual([extractRawBinaryName(raw), normalizeExecutableName(raw)], [exact, name], raw);
  }
  assert.deepEqual(
    splitAndTokenize("a b; c").map((s) => s.precedingOperator),
    ["", ";"],
  );
  const seg = analyze("A=1 npm i x 2>&1 | tail").segments;
  assert.deepEqual(
    seg.map((s) => [s.tokens, s.envAssignments, s.executable, s.args, s.precedingOperator]),
    [
      [["A=1", "npm", "i", "x"], ["A=1"], "npm", ["i", "x"], ""],
      [["tail"], [], "tail", [], "|"],
    ],
  );
  assert.match(
    analyze("/v/bin/pip install x").invocations[0]!.bypassReason!,
    /source \/v\/bin\/activate && pip install/,
  );
  assert.match(
    analyze("D:\\v\\Scripts\\pip.exe install x", "powershell").invocations[0]!.bypassReason!,
    /D:\\v\\Scripts\\Activate\.ps1; pip install/,
  );
  assert.doesNotMatch(analyze("/usr/sbin/pip install x").invocations[0]!.bypassReason!, /virtualenv/);
  assert.match(analyze("\\npm i x").invocations[0]!.bypassReason!, /alias escape/);
});
