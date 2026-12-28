import assert from "node:assert/strict";
import test from "node:test";
import {
  changesRegistryConfig,
  detectSubcommand,
  findNonRegistrySource,
  findUnsafeInstallFlag,
  isHelpOrVersionOnly,
  isSimpleInstall,
  isUnsafeInstallVariable,
  subcommandIndex,
} from "../src/tools.ts";

/**
 * What each package manager does, written out a second time on purpose: if a name disappears from
 * the lists in src/tools.ts, an install would go unnoticed or a harmless command would be stopped.
 */

const words = (text: string): string[] => text.trim().split(/\s+/);
const calls = (tool: string, list: string[], check: (args: string[]) => boolean): string[] =>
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
      calls(tool, lines, (args) => detectSubcommand(tool, args) !== null),
      [],
    );
    // `setsid npm ci`: only names that are surely an install count there
    assert.deepEqual(
      calls(tool, lines, (args) => detectSubcommand(tool, args, true) !== null),
      [],
    );
    assert.deepEqual(
      calls(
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
      calls(tool, words(list), (args) => detectSubcommand(tool, args) === null),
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

test("commands that install only with a second word", () => {
  const table: Record<string, [installs: string, harmless: string]> = {
    npm: [
      "audit fix|cache add x|pkg set scripts.preinstall=x|init vite|innit vite",
      "audit|audit signatures|cache clean|pkg get scripts|pkg set name=x|pkg delete scripts.x|run install|run-script ci|run fix",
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
      calls(tool, installs.split("|"), (args) => detectSubcommand(tool, args) !== null),
      [],
    );
    assert.deepEqual(
      calls(tool, harmless.split("|"), (args) => detectSubcommand(tool, args) === null),
      [],
    );
  }
  // The same words mean nothing to another tool
  for (const line of ["env use", "global add", "plugin import", "pm trust", "workspaces focus"])
    assert.equal(detectSubcommand("rush", line.split(" ")), null, line);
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
      calls(
        tool,
        f.map((x) => `${x} value ${verb} y`),
        (args) => detectSubcommand(tool, args) === verb && subcommandIndex(tool, args) === 2,
      ),
      [],
    );
    // A folder or workspace called "add"
    assert.deepEqual(
      calls(
        tool,
        f.map((x) => `${x} ${verb} ${harmlessVerb(tool)} y`),
        (args) => detectSubcommand(tool, args) === null,
      ),
      [],
    );
    assert.deepEqual(
      calls(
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
      calls(
        tool,
        f.map((x) => `${x} ${verb} y`),
        (args) => detectSubcommand(tool, args) === verb && subcommandIndex(tool, args) === 1,
      ),
      [],
    );
    // A script or package called "add"
    assert.deepEqual(
      calls(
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

test("options and variables that redirect an install", () => {
  const bad =
    words(`--registry=x --registry --index-url --extra-index-url --extra-index --index --default-index --find-links --userconfig --globalconfig
    --config-file --proxy --https-proxy --http-proxy --noproxy --no-proxy --strict-ssl --no-strict-ssl --cafile --ca --cert --client-cert
    --trusted-host --allow-insecure-host --script-shell --node-options --use-yarnrc --safe-chain-skip-minimum-package-age --@s:registry=x --//host/:_auth=x --REGISTRY`);
  assert.deepEqual(
    bad.filter((f) => findUnsafeInstallFlag("npm", ["install", f]) !== f),
    [],
  );
  assert.equal(findUnsafeInstallFlag("npm", ["install", "registry", "--save-dev", "-i", "-f"]), null);
  for (const flag of [
    "-ihttps://x",
    "-i",
    "-f",
    "--ind",
    "--extra-i=x",
    "--find",
    "--prox",
    "--trus",
    "--python",
  ]) {
    assert.equal(findUnsafeInstallFlag("pip", [flag]), flag);
    assert.equal(findUnsafeInstallFlag("pip3", [flag]), flag);
  }
  assert.equal(findUnsafeInstallFlag("uv", ["-i"]), "-i");
  assert.equal(findUnsafeInstallFlag("uv", ["--python"]), null);
  assert.equal(findUnsafeInstallFlag("pip", ["-r", "x.txt", "--user"]), null);

  const variables =
    words(`npm_config_registry NPM_CONFIG_PROXY npm_config_https_proxy npm-config-registry NPM_CONFIG_USERCONFIG NPM_CONFIG_GLOBALCONFIG NPM_CONFIG_SCRIPT_SHELL
    NPM_CONFIG_NODE_OPTIONS NPM_CONFIG_CAFILE NPM_CONFIG_STRICT_SSL NPM_CONFIG_GIT_X_GIT PIP_INDEX_URL PIP_EXTRA_INDEX_URL PIP_FIND_LINKS PIP_CONFIG_FILE PIP_PROXY
    PIP_TRUSTED_HOST PIP_CERT PIP_PYTHON UV_INDEX UV_INDEX_URL UV_DEFAULT_INDEX UV_EXTRA_INDEX_URL UV_FIND_LINKS UV_CONFIG_FILE UV_INSECURE_HOST YARN_NPM_REGISTRY_SERVER
    YARN_HTTP_PROXY YARN_YARN_PATH YARN_RC_FILENAME BUN_CONFIG_REGISTRY COREPACK_NPM_REGISTRY PDM_PYPI_URL POETRY_REPOSITORIES_X_URL HTTP_PROXY https_proxy ALL_PROXY NO_PROXY
    SAFE_CHAIN_LOGGING AIKIDO_X LD_PRELOAD DYLD_INSERT_LIBRARIES NODE_EXTRA_CA_CERTS NODE_PATH SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE BASH_ENV ENV ZDOTDIR PYTHONPATH
    PYTHONHOME PYTHONSTARTUP GIT_SSH GIT_SSH_COMMAND PKG_EXECPATH`);
  assert.deepEqual(
    variables.filter((v) => !isUnsafeInstallVariable(v, "x")),
    [],
  );
  assert.deepEqual(
    words("CI NODE_ENV FOO NPM_CONFIG_LOGLEVEL PIP_NO_CACHE_DIR UV_CACHE_DIR YARN_CACHE_FOLDER").filter((v) =>
      isUnsafeInstallVariable(v, "x"),
    ),
    [],
  );
  assert.equal(isUnsafeInstallVariable("NODE_OPTIONS", "--max-old-space-size=8192 --no-warnings"), false);
  assert.equal(isUnsafeInstallVariable("NODE_OPTIONS", "--max-old-space-size=8192 --require ./x.js"), true);
});

test("settings that would redirect later installs", () => {
  const changes = (tool: string, line: string): boolean => changesRegistryConfig(tool, line.split(" "));
  const bad: Record<string, string> = {
    npm: "config set registry x|c set registry x|set registry x|config delete registry|config rm proxy|config set https-proxy x|config set strict-ssl false|config set cafile x|config set ca x|config set script-shell x|config set node-options x|config set userconfig x|config set //h/:_authToken=x|config set @s:registry=x|config edit|config --global set registry x|CONFIG SET registry x",
    yarn: "config set npmRegistryServer x|config set yarnPath x|config set unsafeHttpWhitelist x|config unset npmRegistryServer|config import registry",
    pip: "config set global.index-url x|config set global.trusted-host x|config set global.find-links x|config edit",
    poetry: "source add x y|config repositories.x y|config http-basic.pypi u p",
    pdm: "config pypi.url x",
  };
  for (const [tool, lines] of Object.entries(bad))
    assert.deepEqual(
      lines.split("|").filter((l) => !changes(tool, l)),
      [],
      tool,
    );
  const fine: Record<string, string> = {
    npm: "config get registry|config list|config set fund false|set fund false|run set registry|test registry|get registry|source add registry",
    yarn: "config get npmRegistryServer|set registry x|config set cacheFolder x",
    pip: "config list|config get global.index-url|install registry",
    poetry: "source show registry|config virtualenvs.create false|add source",
    pdm: "config venv.in_project true",
  };
  for (const [tool, lines] of Object.entries(fine))
    assert.deepEqual(
      lines.split("|").filter((l) => changes(tool, l)),
      [],
      tool,
    );
});

test("plain installs: exactly what may run without anyone looking", () => {
  const yes: Record<string, string> = {
    npm: "install|i x|add x|ci|clean-install|install -D x|install --omit=dev|update|up x|upgrade x|dedupe|install @s/x@^1.2.3|install x@latest y@~2",
    pnpm: "install|i|add x|add -w x|update|up x|dedupe",
    yarn: "install|add x|up x|upgrade x|dedupe",
    bun: "install|i x|add x|update",
    pip: "install x|download x|install x==1.0|install x[a,b]>=1,<2|install -r requirements.txt|install --requirement req/dev.txt|install -r constraints.in|install --user x",
    pip3: "install x|download x",
    uv: "add x|sync|lock|pip install x|pip sync requirements.txt|sync --frozen",
    poetry: "install|add x|update|lock|sync|install --no-root",
    pdm: "install|add x|update|sync|lock",
  };
  for (const [tool, lines] of Object.entries(yes))
    assert.deepEqual(
      lines.split("|").filter((l) => !isSimpleInstall(tool, l.split(" "))),
      [],
      tool,
    );
  assert.equal(isSimpleInstall("yarn", []), true);

  const no: Record<string, string> = {
    npm: "test|exec x|create x|install ./x|install ../x|install /x|install x/y|install x.tgz|install x.tar|install x.gz|install https://h/x|install git+ssh://h/x|install file:x|install --prefix /x|install --brand-new x|-D install x|install x@npm:y|install x@file:y|install -- x|install",
    pip: "install -r https://h/r.txt|install -r ../r.txt|install -r /etc/r.txt|install -r r.sh|install -r|install x.whl|install x.zip|install x.tar.gz|install x.bz2|install .|install -e .|install -g x|install -f x|install x@git+https://h|install requirements.txt/|install ./r.txt|wheel x|list",
    uv: "pip list|pip uninstall x|pip|run x|tool install x|venv|pip sync ../r.txt|add ./x",
    npx: "x",
    rush: "install",
    cargo: "install x",
  };
  no.npm = no.npm!.replace(/\|install$/, "");
  for (const [tool, lines] of Object.entries(no))
    assert.deepEqual(
      lines.split("|").filter((l) => isSimpleInstall(tool, l.split(" "))),
      [],
      tool,
    );
  for (const tool of ["npm", "pnpm", "bun", "pip", "uv", "poetry", "pdm"])
    assert.equal(isSimpleInstall(tool, []), false, tool);
  assert.equal(isSimpleInstall("npm", ["install", "-r"]), true); // only Python tools read a file after -r
});

test("packages that do not come from a registry are found", () => {
  const found =
    words(`https://h/x.tgz http://h/x git+https://h/x git://h/x ssh://h/x file:../x x@https://h/x.tgz x@git+ssh://h/x github:u/r gitlab:u/r
    bitbucket:u/r gist:123 git@h:u/r user/repo user/repo#main`);
  assert.deepEqual(
    found.filter((a) => findNonRegistrySource(["install", a]) !== a),
    [],
  );
  const fine = words(
    "x @s/x @s/x@1.0 x@^1 requirements/dev.txt req/base.in cfg/a.toml cfg/a.json --prefix=https://h/x -Dgithub:u/r ./x",
  );
  assert.deepEqual(
    fine.filter((a) => findNonRegistrySource(["install", a]) !== null),
    [],
  );
});
