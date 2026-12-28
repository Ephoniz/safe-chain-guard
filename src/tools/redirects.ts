import { set } from "./managers.ts";

/**
 * Options, variables and settings that change where packages come from, who vouches for them, or
 * which program runs during an install.
 */

const REDIRECTING_OPTIONS = set(`--registry --index-url --extra-index-url --extra-index --index
  --default-index --find-links --userconfig --globalconfig --config-file --proxy --http-proxy --https-proxy
  --noproxy --no-proxy --strict-ssl --no-strict-ssl --cafile --ca --cert --client-cert --trusted-host
  --allow-insecure-host --script-shell --node-options --use-yarnrc`);

/** Options of Safe Chain itself, and npm settings for one scope or host (`--@scope:registry`). */
const REDIRECTING_OPTION_START = /^--(?:safe-chain-|@[^:]*:registry|\/\/)/;

/** pip accepts the first letters of an option: `--ind` is `--index-url`. */
const ABBREVIATED_PIP_OPTION = /^--(?:ind|extra-i|find|prox|trus|cert|client|pyth)/;

function isRedirectingOption(tool: string, arg: string): boolean {
  const name = arg.toLowerCase().replace(/=.*$/s, "");
  if (REDIRECTING_OPTIONS.has(name) || REDIRECTING_OPTION_START.test(name)) return true;
  const isPip = tool === "pip" || tool === "pip3";
  if (isPip && ABBREVIATED_PIP_OPTION.test(name)) return true;
  // `-i` is `--index-url` and `-f` is `--find-links`, with or without a space before the address
  return (isPip || tool === "uv") && /^-[if]/.test(arg);
}

export function findUnsafeInstallFlag(tool: string, args: string[]): string | null {
  return args.find((arg) => arg.startsWith("-") && isRedirectingOption(tool, arg)) ?? null;
}

const REDIRECTING_VARIABLES = set(`PIP_INDEX_URL PIP_EXTRA_INDEX_URL PIP_FIND_LINKS PIP_CONFIG_FILE
  PIP_PROXY PIP_TRUSTED_HOST PIP_CERT PIP_PYTHON
  UV_DEFAULT_INDEX UV_EXTRA_INDEX_URL UV_FIND_LINKS UV_CONFIG_FILE UV_INSECURE_HOST
  BUN_CONFIG_REGISTRY COREPACK_NPM_REGISTRY PDM_PYPI_URL
  HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY
  NODE_EXTRA_CA_CERTS SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE
  NODE_PATH PYTHONPATH PYTHONHOME PYTHONSTARTUP BASH_ENV ENV ZDOTDIR GIT_SSH GIT_SSH_COMMAND PKG_EXECPATH`);

/** Families of variables. npm and Yarn read any of their settings from the environment. */
const REDIRECTING_VARIABLE_FAMILIES = [
  /^NPM_CONFIG_.*(?:REGISTRY|PROXY|USERCONFIG|GLOBALCONFIG|SCRIPT_SHELL|NODE_OPTIONS)$/,
  /^NPM_CONFIG_.*(?:CAFILE|STRICT_SSL|_CA|_GIT)$/,
  /^YARN_.*(?:REGISTRY|PROXY|STRICT_SSL|RC_FILENAME|YARN_PATH|CA_FILE|UNSAFE)/,
  /^UV_INDEX.*$/,
  /^POETRY_REPOSITORIES_.*$/,
  /^(?:SAFE_CHAIN|AIKIDO|LD|DYLD)_/,
];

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

const CONFIG_WRITES = set("set delete rm unset import");

/** `poetry config <name> <value>`: naming a value is enough to write it. */
const WRITES_WITHOUT_A_VERB = set("poetry pdm");

/** Persistent settings that would redirect later installs. */
export function changesRegistryConfig(tool: string, args: string[]): boolean {
  const [command, action = ""] = args.filter((a) => !a.startsWith("-")).map((a) => a.toLowerCase());
  if (tool === "poetry" && command === "source" && action === "add") return true;

  const isConfig = command === "config" || command === "c";
  if (isConfig && action === "edit") return true;
  const writes = isConfig
    ? WRITES_WITHOUT_A_VERB.has(tool) || CONFIG_WRITES.has(action)
    : tool === "npm" && command === "set";
  return writes && args.some((arg) => REDIRECTING_SETTING.test(arg) || SHORT_REDIRECTING_SETTING.test(arg));
}
