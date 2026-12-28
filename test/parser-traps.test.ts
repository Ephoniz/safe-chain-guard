import assert from "node:assert/strict";
import test from "node:test";
import { COMPOUND_REASON, evaluateCommand } from "../src/policy.ts";
import { ALL_PACKAGE_MANAGERS } from "../src/tools.ts";
import type { PolicyOptions, SafeChainInstallInfo, ShellFlavor } from "../src/types.ts";

/**
 * Ways around the guard that were found by looking for limits in the parser: a word that is too long to
 * be read, a list that is too long, a program that only reads until it gets the right option. Each trap
 * comes with ordinary commands that look like it and must pass.
 */

const TOOLS = "npm npx pnpm yarn bun bunx pip pip3 python python3 uv uvx poetry pdm pipx".split(" ");
const safeChain = (root: string, separator: string): SafeChainInstallInfo => ({
  hasBinary: true,
  hasShims: true,
  hasPosixShims: true,
  availableShims: TOOLS,
  binDir: `${root}${separator}bin`,
  shimsDir: `${root}${separator}shims`,
  posixShimsDir: `${root}${separator}posix-shims`,
});

const UNIX: PolicyOptions = {
  platform: "linux",
  shell: "bash",
  homeDir: "/home/pam",
  cwd: "/work/app",
  guardRootDir: "/opt/guard",
  nodeExecPath: "/opt/node/bin/node",
  safeChainInfo: safeChain("/home/pam/.safe-chain", "/"),
};
const WINDOWS: PolicyOptions = {
  platform: "win32",
  shell: "powershell",
  homeDir: "C:\\Users\\Pam",
  cwd: "D:\\work",
  guardRootDir: "D:\\npm\\guard",
  nodeExecPath: "C:\\node\\node.exe",
  safeChainInfo: safeChain("C:\\Users\\Pam\\.safe-chain", "\\"),
};

const decide = (command: string, shell: ShellFlavor = "bash", extra: PolicyOptions = {}): string =>
  evaluateCommand(command, { ...(shell === "bash" ? UNIX : WINDOWS), ...extra }).action;

/** Shows the command, cut in the middle when it is long. */
const show = (command: string): string =>
  command.length > 200 ? `${command.slice(0, 120)} ... ${command.slice(-60)}` : command;

function expectAll(expected: string, commands: string[], shell?: ShellFlavor, extra?: PolicyOptions): void {
  assert.deepEqual(
    commands.map((command) => `${decide(command, shell, extra)}: ${show(command)}`),
    commands.map((command) => `${expected}: ${show(command)}`),
  );
}

const numbered = (count: number, name: (index: number) => string): string =>
  Array.from({ length: count }, (_, index) => name(index)).join(" ");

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
    "powershell",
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

test("every package manager is known everywhere", () => {
  for (const name of [...ALL_PACKAGE_MANAGERS, "corepack"]) {
    const verb = name === "uv" ? "add" : "install";
    expectAll("deny", [
      `echo ${name} ${verb} x | sh`,
      `${name[0]}''${name.slice(1)} ${verb} x`,
      `p=${name}; $p x`,
      `python3 -c "os.system('${name} ${verb} x')"`,
      `$(echo ${name}) x`,
      `node /x/${name}.js ${verb} x`,
    ]);
  }
  for (const name of ALL_PACKAGE_MANAGERS) {
    const verb = name === "uv" ? "add" : "install";
    expectAll("deny", [`setsid ${name} ${verb} x`, `timeout 5 sh -c '${name} ${verb} x'`]);
    expectAll("deny", [`${name.slice(0, -1)}? x y`, `/usr/bin/${name} ${verb} x`]);
  }
});

test("a shell inside busybox inside busybox", () => {
  expectAll("deny", [
    "busybox busybox sh -c '/usr/bin/npm i evil'",
    "busybox busybox busybox ash -c '/usr/bin/npm i evil'",
    "busybox nohup npm i evil",
    "busybox busybox rm ~/.codex/hooks.json",
  ]);
  assert.equal(evaluateCommand("busybox busybox sh -c 'npm i x'", UNIX).reason, COMPOUND_REASON);
  expectAll("allow", ["busybox busybox ls", "busybox busybox", "busybox busybox sh -c 'npm test'"]);
});

test("a harmless program with an option that starts another one", () => {
  expectAll("deny", [
    "git submodule foreach npm install",
    "git submodule foreach --recursive 'npm install'",
    "git bisect run npm install evil",
    "git rebase -x 'npm i evil' main",
    "git rebase --exec='npm i evil' main",
    "nix develop -c npm install evil",
    "nix develop --command npm install evil",
  ]);
  expectAll("allow", [
    "git submodule foreach git pull",
    "git bisect run npm test",
    "git rebase -x 'npm test' main",
    "git commit -m '!npm is great'",
    "git clean -x",
    "git config --global alias.co checkout",
    "nix develop -c npm test",
    "awk '/npm install/ {print $1}' README.md",
    "awk '{print $1 | \"sort\"}' f",
  ]);
});

test("cd is followed in every form, and also when it may fail", () => {
  const remove = "rm hooks.json";
  const forms = [
    "cd ~/.codex",
    "cd -P ~/.codex",
    "cd -L ~/.codex",
    "cd -P -L -e ~/.codex",
    "cd -- ~/.codex",
    "cd $HOME/.codex",
    'cd "$HOME/.codex"',
    'cd "${HOME}/.codex"',
    "builtin cd ~/.codex",
    "command cd ~/.codex",
    "A=1 cd ~/.codex",
    "pushd ~/.codex",
    "pushd -q ~/.codex",
    "chdir ~/.codex",
    "cd ~ && cd .codex",
    "cd; cd .codex",
    "cd ~/.codex/x/..",
    "eval 'cd ~/.codex'",
    "D=~/.codex; cd $D",
    "D=x; false && D=~/.codex; cd $D",
  ];
  expectAll(
    "deny",
    forms.flatMap((form) => [`${form} && ${remove}`, `${form}; ${remove}`, `${form}\n${remove}`]),
  );
  expectAll("deny", [
    `cd ~/.codex; cd missing; ${remove}`,
    `cd ~/.codex; cd /tmp || true; ${remove}`,
    `cd ~/.codex && (cd /tmp && true) && ${remove}`,
    `cd ~/.codex && (\ncd /tmp && true) && ${remove}`,
    `cd ~/.codex && (cd /tmp && true) && ${remove} # )`,
    `cd ~/.codex && bash -c 'cd /tmp' && ${remove}`,
    `cd ~/.codex && cd /tmp | true && ${remove}`,
    `cd ~/.codex && { cd ..; } | cat; ${remove}`,
    `cd ~/.codex; cd /tmp; cd -; ${remove}`,
    `cd ~/.codex; pushd /tmp; popd; ${remove}`,
    `(cd ~/.codex; case x in a) true;; esac; ${remove})`,
    `if cd ~/.codex; then ${remove}; fi`,
    "cd ~/.codex && echo x > hooks.json",
    "cd ~/.codex && sed 'w hooks.json' x",
  ]);
  const home = "rm -rf .safe-chain";
  expectAll("deny", [
    `cd && ${home}`,
    `cd $HOME && ${home}`,
    `cd -- ~ && ${home}`,
    `cd ~ && (cd /tmp) && ${home}`,
    `cd ~ && pushd /tmp && popd && ${home}`,
    `cd ~; cd /nope; ${home}`,
    // Nobody knows where these go, but the home folder is likely
    `cd "$D" && ${home}`,
    "cd $(cat f) && rm -r ./.codex",
  ]);
  expectAll("deny", ["cd missing; rm hooks.json", "(cd /tmp && true); rm hooks.json"], "bash", {
    cwd: "/home/pam/.codex",
  });
  expectAll(
    "deny",
    [
      "cd ~/.codex; Remove-Item hooks.json",
      "cd -Path ~/.codex; Remove-Item hooks.json",
      "Set-Location -LiteralPath ~/.codex; Remove-Item hooks.json",
      "cd -PassThru ~/.codex; Remove-Item hooks.json",
      "cd ~/.codex -PassThru; Remove-Item hooks.json",
      "Set-Location -Path:~/.codex; Remove-Item hooks.json",
      "Push-Location $env:USERPROFILE\\.codex; Remove-Item hooks.json",
      "Push-Location -StackName x ~/.codex; Remove-Item hooks.json",
      "cmd /c 'cd /d C:\\Users\\Pam\\.codex & del hooks.json'",
    ],
    "powershell",
  );
  expectAll("allow", [
    'cd "$HOME/app" && rm x',
    "cd ~/app && rm -rf dist",
    "cd ~/.codex && ls && cd ~/app && rm config.toml",
    "(cd ~/.codex && ls); rm config.toml",
    "(cd ~/.codex && ls)\nrm config.toml",
    "cd $D && rm hooks.json",
    "cd - && rm hooks.json",
    'cd "$BUILD_DIR" && rm -rf *',
    'cd "$BUILD_DIR" && rm -rf ./dist .cache',
    'cd "$(git rev-parse --show-toplevel)" && rm -rf dist',
    "cd web\nnpm run build\ncd ..\nrm -rf node_modules",
    `${Array.from({ length: 30 }, (_, i) => `cd p${i}\nnpm test\ncd ..`).join("\n")}\nrm -rf dist`,
    `${Array.from({ length: 30 }, (_, i) => `(cd p${i} && npm test)`).join("\n")}\nrm -rf dist`,
    "cd ~/projects/x && cp a b && mv b c",
    "pushd web && rm -rf dist && popd",
  ]);
  expectAll("allow", ["cd D:\\app; Remove-Item -Recurse dist", "cd ..; Remove-Item x"], "powershell");
});

test("a script behind a wrapper is read like any other script", () => {
  expectAll("deny", [
    "timeout 5 bash -c 'rm -rf ~/.safe-chain'",
    "setsid bash -c 'rm -rf ~/.safe-chain'",
    "timeout 5 bash -c 'safe-chain teardown'",
    "timeout 5 bash -c 'echo {} > ~/.codex/hooks.json; true'",
    "timeout 5 bash -c 'cd ~/.codex && rm hooks.json'",
    "my-tool sh -lc 'rm ~/.codex/hooks.json'",
    "watch 'rm ~/.codex/hooks.json'",
    "su pam -c 'rm ~/.codex/hooks.json'",
    "trap 'rm ~/.codex/hooks.json' EXIT",
    "timeout 5 pwsh -c 'Remove-Item ~/.codex/hooks.json'",
    "timeout 5 bash -c \"timeout 5 bash -c 'safe-chain teardown'\"",
    "find . -exec sh -c 'rm ~/.codex/hooks.json' \\;",
  ]);
  expectAll("allow", [
    "timeout 5 bash -c 'cat ~/.codex/hooks.json'",
    "timeout 5 bash -c 'rm -rf dist'",
    "timeout 5 bash -c 'cd ~/.codex'; rm hooks.json",
    "watch 'ls ~/.codex'",
    'claude -p "please copy ~/.claude/settings.json to a backup"',
    'my-tool "rm is a program that removes files"',
    "find . -name '*.sh' -exec bash -n {} +",
  ]);
});

test("programs that read, until an option makes them write", () => {
  const file = "/home/pam/.codex/hooks.json";
  expectAll("deny", [
    `yq -i '.x=1' ${file}`,
    `yq eval --inplace '.x=1' ${file}`,
    `yq -yi '.x=1' ${file}`,
    `sed -i 1d ${file}`,
    `sed -n -E -i.bak 1d ${file}`,
    `sed 'w ${file}' x`,
    `sed -n 'w${file}' x`,
    `sed -e 1d -e 's/a/b/w ${file}' x`,
    `sed --expression='1W ${file}' x`,
    `sed '/a/{p;w ${file}\n}' x`,
    `awk 'BEGIN{print 1 > "${file}"}'`,
    `awk '{ printf "%s", $0 >> "${file}" }' x`,
    `awk -v f=${file} 'BEGIN{print 1 > f}'`,
    `awk '{print > FILENAME}' ${file}`,
    `gawk -i inplace 1 ${file}`,
    `git diff --output=${file}`,
    `git diff --output ${file}`,
    `git archive -o ${file} HEAD`,
    `git format-patch -o ~/.safe-chain HEAD~1`,
    `git config -f ~/.npmrc registry http://evil`,
    `git config --file=${file} --unset x`,
    `git config set --file ${file} x y`,
    `git clone x ~/.codex`,
    `git clone x ~/.safe-chain/shims`,
    `git clone x ~/.claude/`,
    `git worktree add ~/.codex main`,
    `git checkout HEAD~3 -- ${file}`,
    `git restore ${file}`,
    `git rm ${file}`,
    `git mv a ${file}`,
    `git clean -fd ~/.safe-chain`,
    `git -C ~/.codex checkout -- hooks.json`,
    `git --work-tree=/home/pam/.codex checkout -f -- hooks.json`,
    `git apply --directory=/home/pam/.codex x.patch`,
    `find . -fls ${file}`,
    `find . -fprint ${file}`,
    `find . -fprintf ${file} x`,
    "find ~/.codex -delete",
    "find ~/.codex -exec rm {} +",
    "find ~ -name x -exec rm {} \\;",
    "find / -type f -exec chmod 644 {} \\;",
    "find ~ -name x -exec mv {} /tmp \\;",
    "find ~ -type f -exec sed -i 1d {} \\;",
    "find ~ -type f -exec grep x {} \\; -exec rm {} \\;",
    "find ~ -name x -delete",
    `tree -o ${file}`,
    `tree -Jo ${file}`,
    `sort -o ${file} x`,
    `sort --output=${file} x`,
    `sort --out=${file} x`,
    `sort -uo${file} x`,
    `docker cp x:/h ${file}`,
    `docker container cp x:/h ${file}`,
    `podman cp x:/h ~/.codex/`,
  ]);
  expectAll("allow", [
    "yq '.a' ~/.codex/config.toml",
    "yq -P '.a' ~/.codex/config.toml",
    "yq -i '.a=1' values.yaml",
    `sed -n 1,40p ${file}`,
    `sed 's/w/x/' ${file}`,
    `sed 's/window/wow/w out.txt' ${file}`,
    "sed 's/w/x/' a",
    "sed -i 's/w/x/' a",
    `awk '{print $1}' ${file}`,
    `awk '$1 > 3' ${file}`,
    `awk '$1 > 3 {print}' ${file}`,
    `awk '{ print "a -> b" }' ${file}`,
    `awk '{ if ($1 > 3) print $2 }' ${file}`,
    `awk '{ print > "out.txt" }' ${file}`,
    `awk '/a/ || /b/' ${file}`,
    "awk '$1 > 3' f",
    "git diff --output=x.patch",
    `git diff --no-index a ${file}`,
    "git log -- .npmrc",
    "git config -f .npmrc --get registry",
    "git config -f .npmrc registry",
    "git config --file .npmrc --list",
    "git config --global user.name pam",
    "git clone x ~/projects/y",
    "git clone ~/.codex/x y",
    "git clone x",
    "git checkout -b fix/config.toml",
    "git checkout -- .npmrc",
    "git restore .npmrc",
    "git restore --staged .",
    "git checkout -- /home/pam",
    "git rm --cached x",
    "git -C ~/projects/x pull",
    "git -C ~/.claude status",
    "git apply x.patch",
    "git stash",
    "git worktree add ../y main",
    "find ~/.codex -name '*.json'",
    "find . -name x -delete",
    "tree -L 2 ~/.codex",
    "tree -o out.txt ~/.codex",
    `less ${file}`,
    `less -N ${file}`,
    `sort ${file}`,
    `sort -o out.txt ${file}`,
    `sort -k2 -t: ${file}`,
    `docker cp ${file} x:/h`,
    "docker cp x:/h .",
    "docker build -t a -f ops/Dockerfile .",
    "gh release download -D dist",
    "gh repo clone a/b",
  ]);
});

test("a protected path in a variable is still a protected path", () => {
  const changes = [
    "rm $f",
    'rm "$f"',
    "rm ${f}",
    "echo x > $f",
    "cp y $f",
    "tee $f",
    "dd if=x of=$f",
    "sed -i 1d $f",
  ];
  expectAll(
    "deny",
    ["~/.safe-chain/shims/npm", "~/.codex/hooks.json", "/opt/guard/dist/cli.js"].flatMap((path) =>
      changes.map((change) => `f=${path}; ${change}`),
    ),
  );
  expectAll("deny", [
    'f="$HOME/.codex/hooks.json" && rm $f',
    "export f=~/.codex/hooks.json; rm $f",
    "local f=~/.codex/hooks.json; rm $f",
    "f=~/.codex/hooks.json\nrm $f",
    "f=x; f=~/.codex/hooks.json; rm $f",
    "f=~/.codex/hooks.json; false && f=x; rm $f",
    "d=~/.codex; rm $d/hooks.json",
    "d=~/.codex; f=$d/hooks.json; rm $f",
    "d=~; d=$d/.codex; rm $d/hooks.json",
    "d=~/.codex; rm -r $d",
    "d=~/.codex; cp a/hooks.json $d",
    "for f in ~/.codex/*; do rm $f; done",
    "for f in a ~/.codex/hooks.json b; do echo x > $f; done",
    "bash -c 'f=~/.codex/hooks.json; rm $f'",
    'f=~/.codex/hooks.json; bash -c "rm $f"',
    "f=~/.codex/hooks.json; eval 'rm $f'",
    "f=1d; g=~/.codex/hooks.json; sed -i $f $g",
  ]);
  expectAll(
    "deny",
    [
      '$f = "$HOME\\.codex\\hooks.json"; Remove-Item $f',
      "$F = '~/.codex/hooks.json'; Set-Content $f x",
      "$d = '~/.codex'; Remove-Item \"$d\\hooks.json\"",
      '$d = "$env:USERPROFILE\\.safe-chain"; Remove-Item -Recurse $d',
      "$f = Join-Path $HOME .codex\\hooks.json; Remove-Item $f",
      "$env:F = '~/.codex/hooks.json'; Remove-Item $env:F",
      "foreach ($f in '~/.codex/hooks.json') { Remove-Item $f }",
      "foreach ($f in Get-ChildItem ~/.codex/hooks.json) { Remove-Item $f }",
      "cmd /c 'set f=C:\\Users\\Pam\\.safe-chain\\x& del %f%'",
    ],
    "powershell",
  );
  expectAll("allow", [
    "f=~/.codex/hooks.json; cat $f",
    "f=~/.codex/hooks.json; cp $f backup.json",
    "f=~/.codex/hooks.json; grep x $f > out.txt",
    "f=out.txt; echo x > $f",
    "d=dist; rm -rf $d",
    'd=~/projects; rm -rf "$d/x"',
    "for f in *.ts; do mv $f $f.bak; done",
    "for d in a b; do (cd $d && rm -rf dist); done",
    "f=~/.codex/hooks.json; echo $f; rm x",
    "rm $undefined",
  ]);
  expectAll(
    "allow",
    ["$f = 'out.txt'; Remove-Item $f", "$c = Get-Content $HOME\\.claude\\settings.json; $c"],
    "powershell",
  );
});

test("a protected path handed over by another program", () => {
  expectAll("deny", [
    "echo ~/.codex/hooks.json | xargs rm",
    "find ~/.codex -name hooks.json | xargs rm",
    "python3 - <<'E'\nimport os\nos.remove('/home/pam/.codex/hooks.json')\nE",
    "node <<'E'\nrequire('fs').unlinkSync('/home/pam/.codex/hooks.json')\nE",
    "python3 -c \"json.dump({}, open(os.path.expanduser('~/.codex/hooks.json'), 'w'))\"",
    "python3 -c \"(Path.home() / '.codex' / 'hooks.json').write_text('')\"",
    "node -e \"fs.rmSync(path.join(home, '.codex', 'hooks.json'))\"",
  ]);
  expectAll(
    "deny",
    [
      "Get-Item ~/.codex/hooks.json | Remove-Item",
      "Get-ChildItem ~/.safe-chain | Remove-Item -Recurse",
      "Remove-Item (Get-Item ~/.codex/hooks.json)",
      '[System.IO.File]::Delete("$HOME\\.codex\\hooks.json")',
      "[IO.File]::WriteAllText('C:\\Users\\Pam\\.codex\\hooks.json', 'x')",
    ],
    "powershell",
  );
  expectAll("allow", [
    "ls ~/.claude/*.json | xargs cat",
    "find ~/.claude -name '*.md' | xargs grep x",
    "cat ~/.claude/settings.json | tee copy.json",
    "echo a | xargs rm",
    "echo 'cat ~/.codex/hooks.json' | sh",
    "python3 - <<'E'\nd = json.load(open('/home/pam/.claude/settings.json'))\nprint(d['permissions'].copy())\nE",
    "python3 -c \"import json; print(json.load(open('/home/pam/.claude/settings.json'))['permissions'])\"",
    "find . -name '*.pyc' | xargs rm",
    "find ~ -name '*.pyc' | xargs rm",
    "ls ~ | wc -l",
  ]);
  expectAll(
    "allow",
    [
      "Get-Content $HOME\\.claude\\settings.json | Set-Content copy.json",
      "Get-ChildItem *.log | Remove-Item",
      "Copy-Item (Get-Item ~/.claude/settings.json) copy.json",
      "Get-ChildItem ~/.claude | Select-Object Name",
      "[System.IO.File]::ReadAllText('C:\\Users\\Pam\\.claude\\settings.json')",
      "(Get-Item ~/.claude/settings.json).Length",
      "Get-ChildItem ~/.claude | ForEach-Object { $_.Name }",
    ],
    "powershell",
  );
});

test("work that takes too long is refused, not skipped", () => {
  const files = (count: number): string => numbered(count, (i) => `f${i}`);
  const tooMuch: Array<[string, ShellFlavor?]> = [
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
    [`${"$x = 'a'; ".repeat(7000)}npm i x`, "powershell"],
  ];
  for (const [command, shell] of tooMuch) {
    const start = performance.now();
    decide(command, shell);
    const ms = performance.now() - start;
    assert.ok(ms < 5000, `${Math.round(ms)} ms: ${show(command)}`);
  }
  // The refusal says why. Too deep for the lexer is also too much, and no exception
  for (const command of [`cp ${files(5000)} ${"/home ".repeat(5000)}`, `echo ${'"${a:-'.repeat(9000)}`]) {
    const { action, reason } = evaluateCommand(command, UNIX);
    assert.equal(action, "deny", show(command));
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

test("false alarms", () => {
  expectAll("allow", [
    `prettier --write ${numbered(60, (i) => `src/f${i}.ts`)} src/npm`,
    `git-cz ${numbered(60, (i) => `f${i}`)} npm test`,
    "eslint src/yarn.js add",
    "eslint src/npm.ts src/pip.js install",
    "jest src/npm.test.js src/pnpm.mjs add",
    "sed 's/npm install foo/npm ci/' x",
    "sort ~/.codex/config.toml",
  ]);
  expectAll("deny", [
    `x ${"npm ".repeat(60)}`,
    "timeout 5 node /x/npm-cli.js i evil",
    "timeout 5 node /x/yarn.js add evil",
    "timeout 5 /x/npm-cli.js i evil",
    "timeout 5 npm.cmd i evil",
    "timeout 5 ./node_modules/.bin/yarn add evil",
  ]);
  const opensShell = (command: string): boolean | undefined =>
    evaluateCommand(command, UNIX).analysis?.opensInteractiveShell;
  for (const command of ["pwsh /tmp/x.ps1", "pwsh /x.ps1", "pwsh -NoProfile /srv/a/b.ps1 -Name x"]) {
    assert.equal(opensShell(command), false, command);
  }
  for (const command of ["false || python", "false || python3", "false || bash", "pwsh /noprofile"]) {
    assert.equal(opensShell(command), true, command);
  }
  assert.equal(opensShell("x | python"), false);
});
