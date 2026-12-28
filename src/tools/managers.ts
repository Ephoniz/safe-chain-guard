/**
 * What is known about each package manager.
 *
 * A new command or option of a known manager is one word in its lists. A new manager needs:
 * - a record here, in `MANAGERS`, or in `DIRECT_EXEC_TOOLS` when it only runs packages;
 * - its name in `MANAGER_NAMES` of `parser/names.ts`;
 * - the options and variables that redirect it, in `redirecting-options.ts` and `redirecting-settings.ts`;
 * - its registry settings file in `protected/names.ts`.
 * Safe Chain has to support it too: without a shim every install with it is denied.
 */

/** A list of names, separated by spaces or line breaks. */
export const set = (names: string): ReadonlySet<string> => new Set(names.split(/\s+/).filter(Boolean));

export interface PackageManager {
  /** Commands that fetch packages, or run something that was fetched. */
  installs: ReadonlySet<string>;
  /** Commands that install only when one of these words follows: `npm audit fix`. */
  installsWith?: ReadonlyMap<string, ReadonlySet<string>>;
  /**
   * Commands known to fetch nothing. A tool with this list treats an unknown command as an install,
   * because npm accepts abbreviations and typos. The others run project scripts by their bare name
   * (`yarn dev`), so there an unknown command counts as a script.
   */
  harmless?: ReadonlySet<string>;
  /** Options that take the next word as their value. */
  valueOptions: ReadonlySet<string>;
  /** Options without a value. A `--no-...` option has none, unless `valueOptions` says so. */
  switches: ReadonlySet<string>;
  /** Installs that Safe Chain checks in full. */
  plainInstalls?: ReadonlySet<string>;
}

const NPM: PackageManager = {
  installs: set(`install i in ins inst insta instal isnt isnta isntal isntall add ci clean-install ic
    install-clean isntall-clean update up upgrade udpate create exec x rebuild rb link ln dlx
    install-ci-test cit clean-install-test sit install-test it pack dedupe ddp explore`),
  installsWith: new Map([
    ["audit", set("fix")],
    ["cache", set("add")],
  ]),
  harmless: set(`run run-script rum urn test t tst start stop restart ls list la ll view v info show
    outdated version verison whoami publish unpublish login logout adduser add-user config c get set help
    hlep help-search explain why fund uninstall un unlink remove rm r prune root prefix bin docs home repo
    bugs issues owner author access token team org profile deprecate undeprecate dist-tag dist-tags ping
    search s se find star stars unstar diff doctor query sbom shrinkwrap completion edit hook stage trust
    llms`),
  valueOptions: set(`--prefix -c -w --workspace --loglevel --registry --cache --userconfig --globalconfig
    --omit --include --tag --location --otp --scope --script-shell --node-options`),
  switches: set(`-g --global -f --force -s --silent -d -dd -ddd --verbose -q --quiet --yes -y --no --ws -ws
    --workspaces --include-workspace-root --if-present --ignore-scripts --json --long --parseable
    --production --offline --prefer-offline --prefer-online --save --save-dev --save-exact --save-optional
    --save-peer --dry-run --legacy-peer-deps --strict-peer-deps --foreground-scripts`),
  plainInstalls: set("install i add ci clean-install update up upgrade dedupe"),
};

const PNPM: PackageManager = {
  installs: set(`install i add ci clean-install update up upgrade dlx create exec rebuild rb link ln fetch
    patch dedupe import install-test it self-update deploy`),
  // These download a Node.js version
  installsWith: new Map([
    ["env", set("use add set")],
    ["runtime", set("use add set")],
    ["rt", set("use add set")],
  ]),
  valueOptions: set(`-c --dir -f --filter --filter-prod --reporter --loglevel --store-dir --config-dir
    --registry`),
  switches: set(`-w --workspace-root -r --recursive -g --global -s --silent --stream --aggregate-output
    --color --use-stderr --parallel --frozen-lockfile --prefer-offline --offline -y`),
  plainInstalls: set("install i add update up dedupe"),
};

const YARN: PackageManager = {
  // The last five count after `yarn workspaces foreach`. On their own, the word after them decides.
  installs: set(`install add up upgrade upgrade-interactive dlx create link patch dedupe rebuild import
    unplug init global set policies plugin`),
  installsWith: new Map([
    ["global", set("add upgrade")],
    ["set", set("version set-version")],
    ["policies", set("version set-version")],
    ["plugin", set("import")],
  ]),
  valueOptions: set(`--cwd --mutex --registry --cache-folder --modules-folder --global-folder
    --preferred-cache-folder`),
  switches: set(`-s --silent --verbose --json --offline --frozen-lockfile --non-interactive
    --prefer-offline --immutable --ignore-scripts`),
  plainInstalls: set("install add up upgrade dedupe"),
};

const BUN: PackageManager = {
  installs: set("install i add a update upgrade x create c link patch"),
  installsWith: new Map([["pm", set("migrate trust")]]),
  valueOptions: set("--cwd -c --config --registry --cache-dir --env-file"),
  switches: set(`-g --global --silent --verbose --frozen-lockfile -p --production --bun -b --watch --hot`),
  plainInstalls: set("install i add update"),
};

const RUSH: PackageManager = {
  installs: set("install update add upgrade-interactive"),
  valueOptions: set(""),
  switches: set("-d --debug -q --quiet"),
};

const PIP: PackageManager = {
  installs: set("install download wheel"),
  harmless: set(`list show freeze check config cache debug inspect help uninstall hash search completion
    index`),
  valueOptions: set(`--python --log --proxy --retries --timeout --exists-action --trusted-host --cert
    --client-cert --cache-dir --keyring-provider --use-feature --use-deprecated`),
  switches: set(`-q --quiet -v --verbose -vv -vvv --isolated --require-virtualenv
    --disable-pip-version-check --debug`),
  plainInstalls: set("install download"),
};

const UV: PackageManager = {
  installs: set("add sync run x lock venv build"),
  installsWith: new Map([
    ["pip", set("install sync compile")],
    ["tool", set("install run upgrade")],
  ]),
  harmless: set(`python cache self version tree export publish init remove help format auth
    generate-shell-completion`),
  valueOptions: set(`--directory --project --config-file --cache-dir --color --python-preference
    --allow-insecure-host --no-binary-package --no-build-package --no-build-isolation-package
    --no-editable-package --no-extra --no-group --no-install-package --no-sources-package`),
  switches: set("-q --quiet -v --verbose -n --offline --native-tls --managed-python"),
  plainInstalls: set("add sync lock pip"),
};

const POETRY: PackageManager = {
  installs: set("install add update lock self sync"),
  harmless: set(`show run build check config env search shell version about new init publish cache list
    help export remove source debug`),
  valueOptions: set("-c --directory -p --project"),
  switches: set("-q --quiet -v -vv -vvv --verbose -n --ansi"),
  plainInstalls: set("install add update lock sync"),
};

const PDM: PackageManager = {
  installs: set("install add update sync self lock build"),
  harmless: set(`show run list config init new info search remove publish cache python use venv plugin fix
    completion export import outdated`),
  valueOptions: set("-c --config -p --project"),
  switches: set("-q --quiet -v --verbose -g --global -n --non-interactive"),
  plainInstalls: set("install add update sync lock"),
};

export const MANAGERS: ReadonlyMap<string, PackageManager> = new Map([
  ["npm", NPM],
  ["pnpm", PNPM],
  ["yarn", YARN],
  ["bun", BUN],
  ["rush", RUSH],
  ["pip", PIP],
  ["pip3", PIP],
  ["uv", UV],
  ["poetry", POETRY],
  ["pdm", PDM],
]);

/** Programs that fetch a package and run it. */
export const DIRECT_EXEC_TOOLS = set("npx pnpx bunx uvx pipx rushx");

export const ALL_PACKAGE_MANAGERS: ReadonlySet<string> = new Set([...DIRECT_EXEC_TOOLS, ...MANAGERS.keys()]);

/** Those that also start as a module: `python -m pip`. */
export const PYTHON_MODULE_MANAGERS = set("pip pip3 pipx uv poetry pdm");
