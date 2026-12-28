import { set } from "./managers.ts";
import { subcommandIndex } from "./subcommand.ts";

/**
 * Settings that change where packages come from, who vouches for them, or which program runs during
 * an install: their names, and the variables and commands that change them.
 */

/**
 * Settings of npm and pnpm, each with the shortest beginning that they accept for it as an option.
 * Anything shorter also fits another setting, and they ignore it: `--strict` is not `--strict-ssl`.
 * A setting is also a variable (`npm_config_git`) and a line in `.npmrc`.
 */
export const NPM_SETTINGS: ReadonlyMap<string, string> = new Map([
  ["registry", "reg"],
  ["proxy", "prox"],
  ["https-proxy", "ht"],
  ["noproxy", "nop"],
  ["userconfig", "userc"],
  ["globalconfig", "globalc"],
  ["ca", "ca"],
  ["cafile", "cafi"],
  ["cert", "ce"],
  ["strict-ssl", "strict-s"],
  ["script-shell", "scr"],
  ["node-options", "nod"],
  ["node-gyp", "node-g"],
  ["git", "git"],
]);

/** Settings of pip. Each is an option and a variable (`PIP_INDEX_URL`). */
export const PIP_SETTINGS = set(`index-url extra-index-url pypi-url find-links trusted-host proxy no-proxy-env
  cert client-cert python`);

const REDIRECTING_VARIABLES = set(`PIP_CONFIG_FILE
  UV_DEFAULT_INDEX UV_EXTRA_INDEX_URL UV_FIND_LINKS UV_CONFIG_FILE UV_INSECURE_HOST
  BUN_CONFIG_REGISTRY COREPACK_NPM_REGISTRY PDM_PYPI_URL
  HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY
  NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE
  NODE_PATH PYTHONPATH PYTHONHOME PYTHONSTARTUP BASH_ENV ENV ZDOTDIR GIT_SSH GIT_SSH_COMMAND PKG_EXECPATH`);

/** `npm_config_<setting>`, also with a scope before it. pnpm has its own `pnpm_config_<setting>`. */
const NPM_VARIABLE = new RegExp(`^P?NPM_CONFIG_(?:.*[^A-Z])?(?:${variablePart(NPM_SETTINGS.keys())})$`);
const PIP_VARIABLE = new RegExp(`^PIP_(?:${variablePart(PIP_SETTINGS)})$`);

/** Yarn, uv and Poetry have more settings than we can name. */
const REDIRECTING_VARIABLE_FAMILIES = [
  NPM_VARIABLE,
  PIP_VARIABLE,
  /^YARN_.*(?:REGISTRY|PROXY|STRICT_SSL|RC_FILENAME|YARN_PATH|CA_FILE|UNSAFE)/,
  /^UV_INDEX.*$/,
  /^POETRY_REPOSITORIES_.*$/,
  /^(?:SAFE_CHAIN|AIKIDO|LD|DYLD)_/,
];

/** `index-url` as it is written in a variable: `INDEX_URL`. */
function variablePart(settings: Iterable<string>): string {
  return [...settings].join("|").replaceAll("-", "_").toUpperCase();
}

/** The only values of NODE_OPTIONS that load no code. */
const HARMLESS_NODE_OPTIONS = /^(?:--max[-_]old[-_]space[-_]size=\d+|--no-warnings|--no-deprecation|\s)*$/;

export function isUnsafeInstallVariable(name: string, value: string): boolean {
  const variable = name.toUpperCase().replace(/-/g, "_");
  if (variable === "NODE_OPTIONS") return !HARMLESS_NODE_OPTIONS.test(value);
  return (
    REDIRECTING_VARIABLES.has(variable) ||
    REDIRECTING_VARIABLE_FAMILIES.some((family) => family.test(variable))
  );
}

/** Settings that redirect later installs. A part of the name is enough: `npmRegistryServer`. */
const REDIRECTING_SETTINGS = set(`registr index find-links repositories pypi proxy trusted-host cafile cert
  strict-ssl strictssl unsafehttp :_auth script-shell node-options yarnpath userconfig globalconfig`);
const REDIRECTING_SETTING = new RegExp([...REDIRECTING_SETTINGS].join("|"), "i");

/** Names that are too short for that: `ca` is also in `cache`. */
const SHORT_REDIRECTING_SETTING = /(?:^|[.\s])ca(?:$|=)|sources?\b/i;

function namesRedirectingSetting(arg: string): boolean {
  const [name = ""] = arg.toLowerCase().split("=");
  return NPM_SETTINGS.has(name) || REDIRECTING_SETTING.test(arg) || SHORT_REDIRECTING_SETTING.test(arg);
}

/** npm accepts the first letters of a command: `npm conf set ...`. */
const CONFIG_COMMANDS = set("config confi conf con c");

const CONFIG_WRITES = set("set delete rm unset import");

/** `poetry config <name> <value>`: naming a value is enough to write it. */
const WRITES_WITHOUT_A_VERB = set("poetry pdm");

/** Persistent settings that would redirect later installs. */
export function changesRegistryConfig(tool: string, args: string[]): boolean {
  const commandAt = subcommandIndex(tool, args);
  const command = args[commandAt]?.toLowerCase() ?? "";
  const rest = args.slice(commandAt + 1);
  const action = rest[subcommandIndex(tool, rest)]?.toLowerCase() ?? "";
  if (tool === "poetry" && command === "source" && action === "add") return true;

  const isConfig = CONFIG_COMMANDS.has(command);
  if (isConfig && action === "edit") return true;
  const writes = isConfig
    ? WRITES_WITHOUT_A_VERB.has(tool) || CONFIG_WRITES.has(action)
    : tool === "npm" && command === "set";
  return writes && args.some(namesRedirectingSetting);
}
