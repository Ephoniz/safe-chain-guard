import { MANAGERS, PYTHON_MODULE_MANAGERS, set } from "./managers.ts";

/** Installs that Safe Chain checks in full, and packages that it cannot check. */

const PLAIN_OPTIONS = set(`-D -E -O -P -S -B -g -f -w -W -r -q -v -U -y
  --save --save-dev --save-exact --save-optional --save-peer --save-prod --no-save
  --dev --peer --optional --exact --tilde --global --force --production --prod
  --frozen-lockfile --no-frozen-lockfile --immutable --frozen --locked --prefer-offline --offline
  --ignore-scripts --legacy-peer-deps --no-audit --no-fund --no-progress --silent --quiet --verbose
  --workspace-root --recursive
  --omit=dev --omit=optional --omit=peer --include=dev --include=optional --include=peer
  --upgrade --user --pre --no-cache-dir --no-deps --break-system-packages
  --all-extras --no-dev --no-interaction --no-root`);

/** `--with=docs,test`, `--extra=postgres` */
const PLAIN_GROUP_OPTION = /^--(?:(?:with|without)=[\w,-]+|(?:extra|group)=[\w-]+)$/;

/** For Python tools these take a value, such as another package index. */
const NOT_PLAIN_IN_PYTHON = set("-f -g -w -W");

/** `react`, `@types/node@^22.1.0` */
const NPM_PACKAGE = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:@[\w.^~<>=|+-]+)?$/i;
const NPM_ARCHIVE = /\.(?:tgz|gz|tar)$/i;

/** `requests`, `django[argon2]>=4.2,<5` */
const PYTHON_PACKAGE =
  /^[a-z0-9][\w.-]*(?:\[[\w,.-]+\])?(?:(?:[<>=!~]=?|===)[\w.*+!-]+(?:,[<>=!~]=?[\w.*+!-]+)*)?$/i;
const PYTHON_ARCHIVE = /\.(?:whl|zip|gz|bz2)$/i;

/** A list of packages inside the project: `requirements/dev.txt`. */
const LOCAL_REQUIREMENTS = /^(?!.*\.\.)\w[\w./-]*\.(?:txt|in)$/;

const isPlainOption = (arg: string): boolean => PLAIN_OPTIONS.has(arg) || PLAIN_GROUP_OPTION.test(arg);

function isPlainForNode(arg: string): boolean {
  if (arg.startsWith("-")) return isPlainOption(arg);
  return NPM_PACKAGE.test(arg) && !NPM_ARCHIVE.test(arg);
}

function isPlainForPython(arg: string, acceptsFiles: boolean): boolean {
  if (arg.startsWith("-")) return isPlainOption(arg) && !NOT_PLAIN_IN_PYTHON.has(arg);
  if (acceptsFiles && LOCAL_REQUIREMENTS.test(arg)) return true;
  return PYTHON_PACKAGE.test(arg) && !PYTHON_ARCHIVE.test(arg);
}

const REQUIREMENTS_OPTIONS = set("-r --requirement");

function areArgumentsPlainForPython(args: string[], acceptsFiles: boolean): boolean {
  return args.every((arg, i) => {
    if (REQUIREMENTS_OPTIONS.has(args[i - 1] ?? "")) return LOCAL_REQUIREMENTS.test(arg);
    if (REQUIREMENTS_OPTIONS.has(arg)) return i + 1 < args.length;
    return isPlainForPython(arg, acceptsFiles);
  });
}

const PLAIN_PIP_COMMANDS = set("install sync");

/**
 * A plain install from the default registry, with nothing that could run or write anything else.
 * In Claude Code's auto mode only these skip its own review.
 */
export function hasPlainArguments(tool: string, args: string[]): boolean {
  const plainInstalls = MANAGERS.get(tool)?.plainInstalls;
  if (!plainInstalls) return false;
  const [command, ...rest] = args;
  if (command === undefined) return tool === "yarn";
  if (!plainInstalls.has(command)) return false;
  if (!PYTHON_MODULE_MANAGERS.has(tool)) return rest.every(isPlainForNode);

  if (tool !== "uv" || command !== "pip") return areArgumentsPlainForPython(rest, false);
  const [pipCommand = "", ...pipArgs] = rest;
  // `uv pip sync requirements.txt` takes files instead of packages
  return PLAIN_PIP_COMMANDS.has(pipCommand) && areArgumentsPlainForPython(pipArgs, pipCommand === "sync");
}

const URL_SOURCE = /(?:^|[@\s])(?:https?|git|ssh|file|git\+\w+):/i;
const GIT_HOST_SOURCE = /^(?:github|gitlab|bitbucket|gist):|^git@/i;

/** npm reads `user/repo` as a GitHub repository. */
const GITHUB_REPOSITORY = /^[\w-][\w.-]*\/[\w.-]+(?:#.*)?$/;
const FILE_IN_FOLDER = /\.(?:txt|in|toml|json)$/;

function isNonRegistrySource(arg: string): boolean {
  if (URL_SOURCE.test(arg) || GIT_HOST_SOURCE.test(arg)) return true;
  return GITHUB_REPOSITORY.test(arg) && !FILE_IN_FOLDER.test(arg);
}

/** A package named by URL, git repository or local file instead of by registry name. */
export function findNonRegistrySource(args: string[]): string | null {
  return args.find((arg) => !arg.startsWith("-") && isNonRegistrySource(arg)) ?? null;
}
