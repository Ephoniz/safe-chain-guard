import { set } from "./managers.ts";
import { NPM_SETTINGS, PIP_SETTINGS } from "./redirecting-settings.ts";
import { ownArguments } from "./subcommand.ts";

/** Options that redirect an install, read the way each package manager reads them. */

/** Refused in full for every tool, wherever they stand. */
const REDIRECTING_OPTIONS = set(`--registry --index-url --extra-index-url --extra-index --index
  --default-index --find-links --userconfig --globalconfig --config-file --proxy --http-proxy --https-proxy
  --noproxy --no-proxy --no-https-proxy --strict-ssl --no-strict-ssl --cafile --ca --cert --client-cert
  --trusted-host --allow-insecure-host --script-shell --node-options --use-yarnrc`);

/** Options of Safe Chain itself, and npm settings for one scope or host (`--@scope:registry`). */
const REDIRECTING_OPTION_START = /^--(?:safe-chain-|@[^:]*:registry|\/\/)/;

function isRedirectingOption(arg: string): boolean {
  const name = arg.toLowerCase().replace(/=.*$/s, "");
  return REDIRECTING_OPTIONS.has(name) || REDIRECTING_OPTION_START.test(name);
}

/** Settings that do harm when they are switched off: `--no-https-proxy` goes around Safe Chain. */
const HARMFUL_WHEN_OFF = set("proxy https-proxy strict-ssl");

/** npm and pnpm accept the beginning of an option, after any number of dashes: `-reg` is `--registry`. */
function isRedirectingNpmOption(arg: string): boolean {
  const [, negations = "", name = ""] = /^-+((?:no-)*)(?:config\.)?([^=]*)/.exec(arg) ?? [];
  const isOff = (negations.length / "no-".length) % 2 === 1;
  return [...NPM_SETTINGS].some(
    ([setting, shortest]) =>
      setting.startsWith(name) && name.startsWith(shortest) && (!isOff || HARMFUL_WHEN_OFF.has(setting)),
  );
}

/** `npx --shell` is `npm exec --script-shell`. */
const isRedirectingNpxOption = (arg: string): boolean =>
  /^-+shell(?:=|$)/.test(arg) || isRedirectingNpmOption(arg);

/** `-i` is `--index-url` and `-f` is `--find-links`, also after letters that take no value: `-qi`. */
const PIP_LETTERS = /^-[UnqvIhV]*[if]/;

/** In pipx `-f` is `--force`. */
const PIPX_LETTERS = /^-[qvfeh]*i/;

/** For tools that accept `--ind` for `--index-url`, and stop when two options start like that. */
function acceptsBeginnings(names: Iterable<string>, letters: RegExp): (arg: string) => boolean {
  return (arg) => {
    const [, name] = /^--([^=]+)/.exec(arg) ?? [];
    return name === undefined ? letters.test(arg) : [...names].some((full) => full.startsWith(name));
  };
}

const isUvIndexLetter = (arg: string): boolean => PIP_LETTERS.test(arg);

const isBunConfig = (arg: string): boolean => /^--config(?:=|$)/.test(arg);

/** What each tool reads differently from the others. */
const OWN_OPTIONS: ReadonlyMap<string, (arg: string) => boolean> = new Map([
  ["npm", isRedirectingNpmOption],
  ["pnpm", isRedirectingNpmOption],
  ["pnpx", isRedirectingNpmOption],
  ["npx", isRedirectingNpxOption],
  ["pip", acceptsBeginnings(PIP_SETTINGS, PIP_LETTERS)],
  ["pip3", acceptsBeginnings(PIP_SETTINGS, PIP_LETTERS)],
  ["pipx", acceptsBeginnings(["index-url"], PIPX_LETTERS)],
  ["uv", isUvIndexLetter],
  ["uvx", isUvIndexLetter],
  ["bun", isBunConfig],
  ["bunx", isBunConfig],
]);

/** `pipx install --pip-args="-i http://..." x` and `pipx runpip x install -i http://...` */
function argumentsForPip(args: string[]): string[] {
  const quoted = args.flatMap((arg, i) => {
    // No other option of pipx starts with these letters
    const [option, value = args[i + 1] ?? ""] = /^--pi[^=]*(?:=(.*))?$/s.exec(arg) ?? [];
    return option ? value.split(/[\s'"]+/) : [];
  });
  const runpip = args.indexOf("runpip");
  return runpip === -1 ? quoted : [...quoted, ...args.slice(runpip + 1)];
}

/** The option that changes where this install gets its packages, or null. */
export function findUnsafeInstallFlag(tool: string, args: string[]): string | null {
  const isOption = (arg: string): boolean => arg.startsWith("-");
  const isOwnOption = OWN_OPTIONS.get(tool);
  return (
    args.filter(isOption).find(isRedirectingOption) ??
    (isOwnOption && ownArguments(tool, args).filter(isOption).find(isOwnOption)) ??
    (tool === "pipx" ? findUnsafeInstallFlag("pip", argumentsForPip(args)) : null)
  );
}
