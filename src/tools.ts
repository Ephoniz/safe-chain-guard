/** What each package manager does with its arguments. */

const set = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/).filter(Boolean));

export const DIRECT_EXEC_TOOLS = set("npx pnpx bunx uvx pipx rushx");

/** Subcommands that fetch packages, or run something fetched. */
const INSTALL_VERBS: Record<string, ReadonlySet<string>> = {
  npm: set(`install i in ins inst insta instal isnt isnta isntal isntall add ci clean-install ic install-clean
    isntall-clean update up upgrade udpate create init innit exec x rebuild rb link ln dlx install-ci-test cit
    clean-install-test sit install-test it pack dedupe ddp explore`),
  pnpm: set(`install i add ci clean-install update up upgrade dlx create exec init rebuild rb link ln fetch patch
    dedupe import env install-test it self-update deploy runtime rt`),
  yarn: set(`install add up upgrade upgrade-interactive dlx create init global link patch dedupe rebuild import
    unplug policies set plugin`),
  bun: set("install i add a update upgrade x create c init link pm patch"),
  rush: set("install update add upgrade-interactive"),
  pip: set("install download wheel"),
  uv: set("pip add sync run tool x lock venv build"),
  poetry: set("install add update lock self sync"),
  pdm: set("install add update sync self lock build"),
};
INSTALL_VERBS.pip3 = INSTALL_VERBS.pip!;

/**
 * Subcommands known not to fetch anything. For these tools an unknown subcommand counts as an
 * install (npm accepts abbreviations and typos). The others run project scripts by bare name
 * (`yarn dev`), so there the list of install verbs decides.
 */
const HARMLESS: Record<string, ReadonlySet<string>> = {
  npm: set(`run run-script rum urn test t tst start stop restart ls list la ll view v info show outdated version
    verison whoami publish unpublish login logout adduser add-user config c get set help hlep help-search explain why
    audit fund uninstall un unlink remove rm r prune root prefix bin docs home repo bugs issues owner author access
    token team org profile deprecate undeprecate dist-tag dist-tags ping search s se find star stars unstar diff
    doctor query sbom shrinkwrap completion cache pkg edit hook stage trust llms`),
  pip: set("list show freeze check config cache debug inspect help uninstall hash search completion index"),
  uv: set("python cache self version tree export publish init remove help format auth generate-shell-completion"),
  poetry: set("show run build check config env search shell version about new init publish cache list help export remove source debug"),
  pdm: set("show run list config init new info search remove publish cache python use venv plugin fix completion export import outdated"),
};
HARMLESS.pip3 = HARMLESS.pip!;

export const ALL_PACKAGE_MANAGERS: ReadonlySet<string> = new Set([
  ...DIRECT_EXEC_TOOLS,
  ...Object.keys(INSTALL_VERBS),
]);

export const PYTHON_MODULE_MANAGERS = set("pip pip3 pipx uv poetry pdm");

const VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  npm: set(`--prefix -c -w --workspace --loglevel --registry --cache --userconfig --globalconfig --omit --include
    --tag --location --otp --scope --script-shell --node-options`),
  pnpm: set("-c --dir -f --filter --filter-prod --reporter --loglevel --store-dir --config-dir --registry"),
  yarn: set("--cwd --mutex --registry --cache-folder --modules-folder --global-folder --preferred-cache-folder"),
  bun: set("--cwd -c --config --registry --cache-dir --env-file"),
  pip: set(`--python --log --proxy --retries --timeout --exists-action --trusted-host --cert --client-cert
    --cache-dir --keyring-provider --use-feature --use-deprecated`),
  uv: set("--directory --project --config-file --cache-dir --color --python-preference --allow-insecure-host"),
  poetry: set("-c --directory -p --project"),
  pdm: set("-c --config -p --project"),
  rush: set(""),
};
VALUE_FLAGS.pip3 = VALUE_FLAGS.pip!;

const BOOLEAN_FLAGS: Record<string, ReadonlySet<string>> = {
  npm: set(`-g --global -f --force -s --silent -d -dd -ddd --verbose -q --quiet --yes -y --no --ws -ws --workspaces
    --include-workspace-root --if-present --ignore-scripts --json --long --parseable --production --offline
    --prefer-offline --prefer-online --save --save-dev --save-exact --save-optional --save-peer --no-save
    --dry-run --legacy-peer-deps --strict-peer-deps --no-audit --no-fund --no-progress --foreground-scripts`),
  pnpm: set(`-w --workspace-root -r --recursive -g --global -s --silent --stream --aggregate-output --color
    --no-color --use-stderr --parallel --frozen-lockfile --prefer-offline --offline -y`),
  yarn: set("-s --silent --verbose --json --offline --frozen-lockfile --non-interactive --prefer-offline --immutable --ignore-scripts"),
  bun: set("-g --global --silent --verbose --no-save --frozen-lockfile -p --production --bun -b --watch --hot"),
  pip: set("-q --quiet -v --verbose -vv -vvv --isolated --no-input --no-color --require-virtualenv --disable-pip-version-check --debug --no-cache-dir"),
  uv: set("-q --quiet -v --verbose -n --no-cache --offline --native-tls --no-config --no-progress --no-python-downloads --managed-python"),
  poetry: set("-q --quiet -v -vv -vvv --verbose -n --no-interaction --no-plugins --no-cache --ansi --no-ansi"),
  pdm: set("-q --quiet -v --verbose -g --global -n --non-interactive"),
  rush: set("-d --debug -q --quiet"),
};
BOOLEAN_FLAGS.pip3 = BOOLEAN_FLAGS.pip!;

export function isHelpOrVersionOnly(args: string[]): boolean {
  return args.length > 0 && args.every((a) => /^(?:-v|-V|--version|-h|--help)$/.test(a));
}

interface SubcommandToken {
  token: string;
  index: number;
  /** False when an unknown flag precedes it: the word may be that flag's value. */
  certain: boolean;
}

/** The words that may be the subcommand. Several when a flag before it is unknown. */
function subcommandCandidates(tool: string, args: string[]): SubcommandToken[] {
  const out: SubcommandToken[] = [];
  let ambiguous = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      if (args[i + 1] !== undefined) out.push({ token: args[i + 1]!.toLowerCase(), index: i + 1, certain: true });
      return out;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      const flag = arg.toLowerCase();
      if (flag.includes("=")) ambiguous = false;
      else if (arg === "-C" || (VALUE_FLAGS[tool]?.has(flag) && !(arg === "-F" && tool === "npm"))) {
        i++;
        ambiguous = false;
      } else ambiguous = !(BOOLEAN_FLAGS[tool]?.has(flag) || /^--no-/.test(flag));
      continue;
    }
    out.push({ token: arg.toLowerCase(), index: i, certain: !ambiguous });
    if (!ambiguous) return out;
    ambiguous = false;
  }
  return out;
}

function classify(tool: string, sub: string, rest: string[], explicitOnly: boolean): string | null {
  const next = subcommandCandidates(tool, rest)[0]?.token;
  const only = (...allowed: string[]): string | null => (next && allowed.includes(next) ? `${sub} ${next}` : null);

  if ((sub === "init" || sub === "innit") && ["npm", "pnpm", "yarn", "bun"].includes(tool)) return next ? "init" : null;
  if (tool === "npm") {
    if (sub === "audit") return only("fix");
    if (sub === "cache") return only("add");
    if (sub === "pkg") return next === "set" && rest.some((a) => /scripts/i.test(a)) ? "pkg set scripts" : null;
    if (sub === "run" || sub === "run-script" || sub === "exec" || sub === "x") return sub.startsWith("run") ? null : sub;
  }
  if (tool === "pnpm") {
    if (sub === "env" || sub === "runtime" || sub === "rt") return only("use", "add", "set");
    if (sub === "recursive" || sub === "multi" || sub === "m") return detectSubcommand(tool, rest, explicitOnly);
  }
  if (tool === "yarn") {
    if (sub === "global") return only("add", "upgrade");
    if (sub === "set" || sub === "policies") return only("version", "set-version");
    if (sub === "plugin") return only("import");
    if (sub === "workspace") {
      const name = subcommandCandidates(tool, rest)[0];
      return name ? detectSubcommand(tool, rest.slice(name.index + 1), explicitOnly) ?? null : null;
    }
    if (sub === "workspaces") {
      if (next === "focus") return "workspaces focus";
      return rest.slice(1).map((a) => a.toLowerCase()).find((a) => INSTALL_VERBS.yarn!.has(a)) ?? null;
    }
  }
  if (tool === "bun" && sub === "pm") return only("migrate", "trust");
  if (tool === "uv" && sub === "pip") return only("install", "sync", "compile");
  if (tool === "uv" && sub === "tool") return only("install", "run", "upgrade");

  if (INSTALL_VERBS[tool]!.has(sub)) return sub;
  if (explicitOnly || !HARMLESS[tool] || HARMLESS[tool]!.has(sub)) return null;
  return sub;
}

/**
 * The installing subcommand, or null when the call fetches nothing.
 * `explicitOnly`: only count known install verbs (used when guessing from another program's words).
 */
export function detectSubcommand(tool: string, args: string[], explicitOnly = false): string | null {
  if (isHelpOrVersionOnly(args)) return null;
  if (DIRECT_EXEC_TOOLS.has(tool)) return explicitOnly && args.length === 0 ? null : "exec";
  if (!INSTALL_VERBS[tool]) return null;
  const candidates = subcommandCandidates(tool, args);
  if (candidates.length === 0) return tool === "yarn" && !explicitOnly ? "install" : null;
  for (const c of candidates) {
    const found = classify(tool, c.token, args.slice(c.index + 1), explicitOnly || !c.certain);
    if (found) return found;
  }
  return null;
}

export function subcommandIndex(tool: string, args: string[]): number {
  return subcommandCandidates(tool, args)[0]?.index ?? -1;
}

/** Options that change where packages come from, what verifies them, or which program is started. */
export function findUnsafeInstallFlag(tool: string, args: string[]): string | null {
  const isPip = tool === "pip" || tool === "pip3";
  for (const arg of args) {
    if (!arg.startsWith("-")) continue;
    const flag = arg.toLowerCase().replace(/=.*$/s, "");
    if (
      /^--(?:registry|index-url|extra-index-url|extra-index|index|default-index|find-links|userconfig|globalconfig|config-file|proxy|https?-proxy|no-?proxy|(?:no-)?strict-ssl|cafile|ca|cert|client-cert|trusted-host|allow-insecure-host|script-shell|node-options|use-yarnrc)$/.test(flag) ||
      /^--(?:safe-chain-|@[^:]*:registry|\/\/)/.test(flag) ||
      (isPip && /^--(?:ind|extra-i|find|prox|trus|cert|client|pyth)/.test(flag)) ||
      ((isPip || tool === "uv") && /^-[if]/.test(arg) && !arg.startsWith("--"))
    ) {
      return arg;
    }
  }
  return null;
}

/** Variables that redirect an install or load code into it. */
export function isUnsafeInstallVariable(name: string, value: string): boolean {
  const n = name.toUpperCase().replace(/-/g, "_");
  if (n === "NODE_OPTIONS") return !/^(?:--max[-_]old[-_]space[-_]size=\d+|--no-warnings|--no-deprecation|\s)*$/.test(value);
  return (
    /^NPM_CONFIG_.*(?:REGISTRY|PROXY|USERCONFIG|GLOBALCONFIG|SCRIPT_SHELL|NODE_OPTIONS|CAFILE|STRICT_SSL|_CA|_GIT)$/.test(n) ||
    /^PIP_(?:INDEX_URL|EXTRA_INDEX_URL|FIND_LINKS|CONFIG_FILE|PROXY|TRUSTED_HOST|CERT|PYTHON)$/.test(n) ||
    /^UV_(?:INDEX.*|DEFAULT_INDEX|EXTRA_INDEX_URL|FIND_LINKS|CONFIG_FILE|INSECURE_HOST)$/.test(n) ||
    /^YARN_.*(?:REGISTRY|PROXY|STRICT_SSL|RC_FILENAME|YARN_PATH|CA_FILE|UNSAFE)/.test(n) ||
    /^(?:BUN_CONFIG_REGISTRY|COREPACK_NPM_REGISTRY|PDM_PYPI_URL|POETRY_REPOSITORIES_.*)$/.test(n) ||
    /^(?:HTTPS?|ALL|NO)_PROXY$/.test(n) ||
    /^(?:SAFE_CHAIN|AIKIDO|LD|DYLD)_/.test(n) ||
    /^(?:NODE_EXTRA_CA_CERTS|NODE_PATH|SSL_CERT_FILE|SSL_CERT_DIR|REQUESTS_CA_BUNDLE|BASH_ENV|ENV|ZDOTDIR|PYTHONPATH|PYTHONHOME|PYTHONSTARTUP|GIT_SSH|GIT_SSH_COMMAND|PKG_EXECPATH)$/.test(n)
  );
}

/** Persistent settings that would redirect later installs. */
export function changesRegistryConfig(tool: string, args: string[]): boolean {
  const words = args.filter((a) => !/^-/.test(a)).map((a) => a.toLowerCase());
  const [first, second] = words;
  if (tool === "poetry" && first === "source" && second === "add") return true;
  const isConfig = first === "config" || first === "c";
  const direct = tool === "npm" && first === "set";
  if (!isConfig && !direct) return false;
  if (isConfig && second === "edit") return true;
  const writes = direct || tool === "poetry" || tool === "pdm" || /^(?:set|delete|rm|unset|import)$/.test(second ?? "");
  return writes && args.some((a) =>
    /registr|proxy|index|find-links|trusted-host|cafile|(?:^|[.\s])ca(?:$|=)|cert|strict-?ssl|script-shell|node-options|userconfig|globalconfig|repositories|sources?\b|pypi|yarnpath|unsafehttp|:_auth/i.test(a),
  );
}

const SIMPLE_SUBCOMMANDS: Record<string, ReadonlySet<string>> = {
  npm: set("install i add ci clean-install update up upgrade dedupe"),
  pnpm: set("install i add update up dedupe"),
  yarn: set("install add up upgrade dedupe"),
  bun: set("install i add update"),
  pip: set("install download"),
  uv: set("add sync lock pip"),
  poetry: set("install add update lock sync"),
  pdm: set("install add update sync lock"),
};
SIMPLE_SUBCOMMANDS.pip3 = SIMPLE_SUBCOMMANDS.pip!;

const SIMPLE_FLAG =
  /^(?:-D|-E|-O|-P|-S|-B|-g|-f|-w|-W|-r|-q|-v|-U|-y|-E|--save(?:-dev|-exact|-optional|-peer|-prod)?|--no-save|--dev|--peer|--optional|--exact|--tilde|--global|--force|--production|--prod|--frozen-lockfile|--no-frozen-lockfile|--immutable|--frozen|--locked|--prefer-offline|--offline|--ignore-scripts|--legacy-peer-deps|--no-audit|--no-fund|--no-progress|--silent|--quiet|--verbose|--workspace-root|--recursive|--omit=(?:dev|optional|peer)|--include=(?:dev|optional|peer)|--upgrade|--user|--pre|--no-cache-dir|--no-deps|--break-system-packages|--all-extras|--no-dev|--no-interaction|--no-root|--without=[\w,-]+|--with=[\w,-]+|--extra=[\w-]+|--group=[\w-]+)$/;

const NPM_SPEC = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[\w.^~<>=|+-]+)?$/i;
const PY_SPEC = /^[a-z0-9][\w.-]*(?:\[[\w,.-]+\])?(?:(?:[<>=!~]=?|===)[\w.*+!-]+(?:,(?:[<>=!~]=?)[\w.*+!-]+)*)?$/i;
const LOCAL_REQUIREMENTS = /^(?!.*:\/\/)(?!.*\.\.)[\w][\w./-]*\.(?:txt|in)$/;

/**
 * A plain install from the default registry, with nothing that could run or write anything else.
 * In Claude Code's auto mode only these skip its own review.
 */
export function isSimpleInstall(tool: string, args: string[]): boolean {
  const allowed = SIMPLE_SUBCOMMANDS[tool];
  if (!allowed) return false;
  if (args.length === 0) return tool === "yarn";
  if (!allowed.has(args[0]!)) return false;
  let rest = args.slice(1);
  if (tool === "uv" && args[0] === "pip") {
    if (rest[0] !== "install" && rest[0] !== "sync") return false;
    rest = rest.slice(1);
  }
  const python = ["pip", "pip3", "uv", "poetry", "pdm"].includes(tool);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (python && (arg === "-r" || arg === "--requirement")) {
      if (!LOCAL_REQUIREMENTS.test(rest[++i] ?? "")) return false;
      continue;
    }
    if (arg.startsWith("-")) {
      if (!SIMPLE_FLAG.test(arg) || (python && /^-[fgwW]$/.test(arg))) return false;
      continue;
    }
    const local = python && LOCAL_REQUIREMENTS.test(arg) && args[1] === "sync";
    if (!local && !(python ? PY_SPEC : NPM_SPEC).test(arg)) return false;
    if (python ? /\.(?:whl|zip|gz|bz2)$/i.test(arg) : /\.(?:tgz|gz|tar)$/i.test(arg)) return false;
  }
  return true;
}

/** A package named by URL, git repository or local file instead of by registry name. */
export function findNonRegistrySource(args: string[]): string | null {
  return (
    args.find(
      (a) =>
        !a.startsWith("-") &&
        (/(?:^|[@\s])(?:https?|git|ssh|file|git\+\w+):/i.test(a) ||
          /^(?:github|gitlab|bitbucket|gist):|^git@/i.test(a) ||
          /^[\w-][\w.-]*\/[\w.-]+(?:#.*)?$/.test(a) && !/\.(?:txt|in|toml|json)$/.test(a)),
    ) ?? null
  );
}
