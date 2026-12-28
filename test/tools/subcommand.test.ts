import assert from "node:assert/strict";
import test from "node:test";
import { detectSubcommand, isHelpOrVersionOnly, subcommandIndex } from "../../src/tools.ts";
import { words } from "../support/lists.ts";

/**
 * Which commands of each package manager install something. The lists of src/tools/managers.ts are
 * written out a second time on purpose: if a name disappears there, an install would go unnoticed or a
 * harmless command would be stopped.
 */

/** The lines that the check gets wrong. */
const wrong = (tool: string, list: string[], check: (args: string[]) => boolean): string[] =>
  list.filter((line) => !check(line.split(" "))).map((line) => `${tool} ${line}`);

const INSTALLS: Record<string, string> = {
  npm: `install i in ins inst insta instal isnt isnta isntal isntall add ci clean-install ic install-clean isntall-clean
    update up upgrade udpate create init innit exec x rebuild rb link ln dlx install-ci-test cit clean-install-test sit
    install-test it pack dedupe ddp explore`,
  pnpm: `install i add ci clean-install update up upgrade dlx create exec init rebuild rb link ln fetch patch dedupe import
    install-test it self-update deploy`,
  yarn: "install add up upgrade upgrade-interactive dlx create init link patch dedupe rebuild import unplug",
  bun: "install i add a update upgrade x create c init link patch",
  rush: "install update add upgrade-interactive",
  pip: "install download wheel",
  pip3: "install download wheel",
  uv: "add sync run x lock venv build",
  poetry: "install add update lock self sync",
  pdm: "install add update sync self lock build",
};

test("every command that installs is known, alone and behind another program", () => {
  for (const [tool, list] of Object.entries(INSTALLS)) {
    const lines = words(list).map((verb) => `${verb} x`);
    assert.deepEqual(
      wrong(tool, lines, (args) => detectSubcommand(tool, args) !== null),
      [],
    );
    // `setsid npm ci`: only names that are surely an install count there
    assert.deepEqual(
      wrong(tool, lines, (args) => detectSubcommand(tool, args, true) !== null),
      [],
    );
    assert.deepEqual(
      wrong(
        tool,
        lines.map((l) => l.toUpperCase()),
        (args) => detectSubcommand(tool, args) !== null,
      ),
      [],
    );
  }
  for (const tool of ["npx", "pnpx", "bunx", "uvx", "pipx", "rushx"]) {
    assert.equal(detectSubcommand(tool, ["x"]), "exec", tool);
    assert.equal(detectSubcommand(tool, []), "exec", tool);
    assert.equal(detectSubcommand(tool, ["x"], true), "exec", tool);
    assert.equal(detectSubcommand(tool, [], true), null, tool); // `which npx` fetches nothing
    assert.equal(detectSubcommand(tool, ["--version"]), null, tool);
  }
  assert.equal(detectSubcommand("yarn", []), "install");
  assert.equal(detectSubcommand("yarn", [], true), null);
  assert.equal(detectSubcommand("npm", []), null);
  assert.equal(detectSubcommand("cargo", ["install", "x"]), null);
});

const HARMLESS: Record<string, string> = {
  npm: `run run-script rum urn test t tst start stop restart ls list la ll view v info show outdated version verison whoami
    publish unpublish login logout adduser add-user config c get set help hlep help-search why audit fund uninstall un unlink
    remove rm r prune root prefix bin docs home repo bugs issues owner author access token team org profile deprecate
    undeprecate dist-tag dist-tags ping search s se find star stars unstar diff doctor query sbom shrinkwrap completion cache
    pkg edit hook stage trust llms explain init`,
  pip: "list show freeze check config cache debug inspect help uninstall hash search completion index",
  pip3: "list show freeze check config cache debug inspect help uninstall hash search completion index",
  uv: "python cache self version tree export publish init remove help format auth generate-shell-completion",
  poetry:
    "show run build check config env search shell version about new init publish cache list help export remove source debug",
  pdm: `show run list config init new info search remove publish cache python use venv plugin fix completion export import outdated`,
  pnpm: "run test why list dev exec-all env recursive init",
  yarn: "run dev build global workspace workspaces set plugin init",
  bun: "run test dev pm init",
  rush: "build",
};

test("every command that fetches nothing passes, and unknown npm, pip, uv, poetry and pdm commands do not", () => {
  for (const [tool, list] of Object.entries(HARMLESS)) {
    assert.deepEqual(
      wrong(tool, words(list), (args) => detectSubcommand(tool, args) === null),
      [],
    );
  }
  for (const tool of ["npm", "pip", "pip3", "uv", "poetry", "pdm"]) {
    assert.equal(detectSubcommand(tool, ["brand-new"]), "brand-new", tool);
    assert.equal(detectSubcommand(tool, ["brand-new"], true), null, tool);
  }
  for (const tool of ["pnpm", "yarn", "bun", "rush"])
    assert.equal(detectSubcommand(tool, ["my-script"]), null, tool);
});

test("some commands install only with a certain second word", () => {
  const table: Record<string, [installs: string, harmless: string]> = {
    npm: [
      "audit fix|cache add x|pkg set scripts.preinstall=x|init vite|innit vite",
      "audit signatures|cache clean|pkg get scripts|pkg set name=x|pkg delete scripts.x|run install|run-script ci|run fix",
    ],
    pnpm: [
      "env use 22|env add 22|runtime set node|rt use 22|recursive add x|multi install|m update|-r add x",
      "env list|runtime list|rt ls|recursive run add|m list",
    ],
    yarn: [
      "global add x|global upgrade|set version 4|policies set-version|plugin import x|workspace web add x|workspaces focus|workspaces foreach -A add x",
      "global list|set resolution|policies x|plugin list|workspace web build|workspaces list|workspaces foreach -A run build",
    ],
    bun: ["pm trust x|pm migrate|init react", "pm ls|pm cache"],
    uv: [
      "pip install x|pip sync r.txt|pip compile r.in|tool install x|tool run x|tool upgrade x",
      "pip list|pip freeze|tool list|tool dir|pip|tool",
    ],
  };
  for (const [tool, [installs, harmless]] of Object.entries(table)) {
    assert.deepEqual(
      wrong(tool, installs.split("|"), (args) => detectSubcommand(tool, args) !== null),
      [],
    );
    assert.deepEqual(
      wrong(tool, harmless.split("|"), (args) => detectSubcommand(tool, args) === null),
      [],
    );
  }
  // The same words mean nothing to another tool
  for (const line of ["env use", "global add", "plugin import", "pm trust", "workspaces focus"])
    assert.equal(detectSubcommand("rush", line.split(" ")), null, line);
});

test("`pnpm env` downloads Node.js with each of its commands", () => {
  for (const command of ["env", "runtime", "rt"]) {
    for (const action of ["use", "add", "set"])
      assert.equal(detectSubcommand("pnpm", [command, action, "22"]), `${command} ${action}`);
  }
});

test("after `yarn workspaces foreach` the lone command decides", () => {
  for (const command of ["add", "init", "global", "set", "policies", "plugin"])
    assert.equal(detectSubcommand("yarn", ["workspaces", "foreach", "-A", command, "x"]), command);
  assert.equal(detectSubcommand("yarn", ["workspaces", "foreach", "-A", "exec", "x"]), null);
});

const VALUE_FLAGS: Record<string, string> = {
  npm: `--prefix -c -w --workspace --loglevel --registry --cache --userconfig --globalconfig --omit --include --tag --location
    --otp --scope --script-shell --node-options -C`,
  pnpm: "-c --dir -f -F --filter --filter-prod --reporter --loglevel --store-dir --config-dir --registry -C",
  yarn: "--cwd --mutex --registry --cache-folder --modules-folder --global-folder --preferred-cache-folder",
  bun: "--cwd -c --config --registry --cache-dir --env-file",
  pip: `--python --log --proxy --retries --timeout --exists-action --trusted-host --cert --client-cert --cache-dir
    --keyring-provider --use-feature --use-deprecated`,
  uv: "--directory --project --config-file --cache-dir --color --python-preference --allow-insecure-host",
  poetry: "-c --directory -p --project -C",
  pdm: "-c --config -p --project",
};

VALUE_FLAGS.pip3 = VALUE_FLAGS.pip!;

const BOOLEAN_FLAGS: Record<string, string> = {
  npm: `-g --global -f -F --force -s --silent -d -dd -ddd --verbose -q --quiet --yes -y --no --ws -ws --workspaces
    --include-workspace-root --if-present --ignore-scripts --json --long --parseable --production --offline --prefer-offline
    --prefer-online --save --save-dev --save-exact --save-optional --save-peer --no-save --dry-run --legacy-peer-deps
    --strict-peer-deps --no-audit --no-fund --no-progress --foreground-scripts --no-anything`,
  pnpm: `-w --workspace-root -r --recursive -g --global -s --silent --stream --aggregate-output --color --no-color --use-stderr
    --parallel --frozen-lockfile --prefer-offline --offline -y`,
  yarn: "-s --silent --verbose --json --offline --frozen-lockfile --non-interactive --prefer-offline --immutable --ignore-scripts",
  bun: "-g --global --silent --verbose --no-save --frozen-lockfile -p --production --bun -b --watch --hot",
  pip: `-q --quiet -v --verbose -vv -vvv --isolated --no-input --no-color --require-virtualenv --disable-pip-version-check
    --debug --no-cache-dir`,
  uv: `-q --quiet -v --verbose -n --no-cache --offline --native-tls --no-config --no-progress --no-python-downloads
    --managed-python`,
  poetry: "-q --quiet -v -vv -vvv --verbose -n --no-interaction --no-plugins --no-cache --ansi --no-ansi",
  pdm: "-q --quiet -v --verbose -g --global -n --non-interactive",
  rush: "-d --debug -q --quiet",
};

BOOLEAN_FLAGS.pip3 = BOOLEAN_FLAGS.pip!;

test("options before the command neither hide an install nor invent one", () => {
  const installVerb = (tool: string): string => (/^pip/.test(tool) ? "install" : "add");
  const harmlessVerb = (tool: string): string =>
    /^pip/.test(tool) ? "show" : tool === "uv" ? "remove" : "run";
  for (const [tool, flags] of Object.entries(VALUE_FLAGS)) {
    const verb = installVerb(tool);
    const f = words(flags);
    assert.deepEqual(
      wrong(
        tool,
        f.map((x) => `${x} value ${verb} y`),
        (args) => detectSubcommand(tool, args) === verb && subcommandIndex(tool, args) === 2,
      ),
      [],
    );
    // A folder or workspace called "add"
    assert.deepEqual(
      wrong(
        tool,
        f.map((x) => `${x} ${verb} ${harmlessVerb(tool)} y`),
        (args) => detectSubcommand(tool, args) === null,
      ),
      [],
    );
    assert.deepEqual(
      wrong(
        tool,
        f.filter((x) => x.startsWith("--")).map((x) => `${x}=v ${harmlessVerb(tool)} ${verb}`),
        (args) => detectSubcommand(tool, args) === null,
      ),
      [],
    );
  }
  for (const [tool, flags] of Object.entries(BOOLEAN_FLAGS)) {
    const verb = installVerb(tool);
    const f = words(flags);
    assert.deepEqual(
      wrong(
        tool,
        f.map((x) => `${x} ${verb} y`),
        (args) => detectSubcommand(tool, args) === verb && subcommandIndex(tool, args) === 1,
      ),
      [],
    );
    // A script or package called "add"
    assert.deepEqual(
      wrong(
        tool,
        f.map((x) => `${x} ${harmlessVerb(tool)} ${verb}`),
        (args) => detectSubcommand(tool, args) === null,
      ),
      [],
    );
  }
  // An option nobody knows: its next word may be a value or the command
  assert.equal(detectSubcommand("npm", ["--brand-new", "install", "x"]), "install");
  assert.equal(detectSubcommand("npm", ["--brand-new", "value", "install", "x"]), "install");
  assert.equal(detectSubcommand("npm", ["--brand-new=1", "test"]), null);
  assert.equal(detectSubcommand("npm", ["--", "install", "x"]), "install");
  assert.equal(detectSubcommand("npm", ["--", "test", "install"]), null);
  assert.equal(detectSubcommand("npm", ["--"]), null);
  assert.equal(detectSubcommand("npm", ["-", "install"]), "-"); // not an option, not a known command

  assert.equal(isHelpOrVersionOnly([]), false);
  for (const flag of ["-v", "-V", "--version", "-h", "--help"])
    assert.equal(isHelpOrVersionOnly([flag]), true);
  assert.equal(isHelpOrVersionOnly(["-h", "install"]), false);
});

test("thousands of unknown options are read in one pass", () => {
  const start = performance.now();
  assert.equal(detectSubcommand("npm", words("--brand-new run ".repeat(7400))), null);
  assert.ok(performance.now() - start < 2000);
});
