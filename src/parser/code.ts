/** Reads code in other languages, as far as needed to see installs and changed files. */
import { ALL_PACKAGE_MANAGERS, changesRegistryConfig, detectSubcommand } from "../tools.ts";
import { MANAGER_NAMES, normalizeExecutableName } from "./names.ts";

/** What starts another program. Code that only writes or replaces the text `npm install` has none of it. */
const STARTS_PROGRAM = [
  /subprocess|child_process|Open3|Deno\.Command|shell ?script|%x\W|\bqx\W/i,
  /(?:system|popen|proc_open|exec|spawn|passthru|\brun)\w{0,20}(?:\s*\(|\s+["'`]|\s+qw)/i,
  // Ruby, Perl and PHP run what is between backticks
  new RegExp(String.raw`(?:^|[=;($]|\bputs)[ \t]*\`[^\`\n]*\b(?:${MANAGER_NAMES})\s`, "im"),
];

/** `import pip; pip.main(['install', 'x'])` */
const CALLS_PIP = /\bpip\.(?:main|_internal)\b|\bfrom\s+pip\b|run_module\W+pip\b/;
const PIP_INSTALLS = /["'](?:install|download|wheel)["']/;

/** `yarn` alone installs the project: `subprocess.run(['yarn'])`. */
const YARN_ALONE = /["'`]yarn["'`]\s*[\])]/;

/** How many words after `npm` can belong to it: `'npm', '--prefix', 'web', 'install'`. */
const WORDS_OF_A_CALL = 20;

/**
 * Whether source code starts an install, or changes where installs come from.
 * Text about installs is no reason to stop it.
 */
export function codeRunsInstall(code: string): boolean {
  if (CALLS_PIP.test(code) && PIP_INSTALLS.test(code)) return true;
  if (!STARTS_PROGRAM.some((start) => start.test(code))) return false;
  return YARN_ALONE.test(code) || code.split(/[);&|]+/).some(namesInstall);
}

function namesInstall(call: string): boolean {
  const words = call.split(/["'`\s,[\](){}]+/).filter(Boolean);
  return words.some((word, at) => {
    const tool = normalizeExecutableName(word);
    if (tool === "corepack") return true;
    if (!ALL_PACKAGE_MANAGERS.has(tool)) return false;
    const args = words.slice(at + 1, at + WORDS_OF_A_CALL);
    return detectSubcommand(tool, args, true) !== null || changesRegistryConfig(tool, args);
  });
}

/** Functions that change files, by the beginning of their name: `rmSync(`, `write_text(`. */
const CHANGING_FUNCTIONS = `write createWrite outputFile outputJson appendFile file_put_contents urlretrieve touch
  truncate delete remove unlink rm rename move mv cp copy2 copy_ copyfile copytree link symlink hardlink
  chmod chown`;
/** The same as programs: `os.system("rm x")`, `run(["rm", x])`. */
const CHANGING_PROGRAMS = "rm mv cp ln tee dd truncate unlink rename chmod";

const oneOf = (names: string): string => `(?:${names.split(/\s+/).join("|")})`;

const FILE_CHANGES = [
  new RegExp(String.raw`(?<!std(?:out|err)\.)\b${oneOf(CHANGING_FUNCTIONS)}\w*\s*\(`, "i"),
  new RegExp(String.raw`(?:["'\`;&|.]|\bsudo)\s*${oneOf(CHANGING_PROGRAMS)}["'\s]`),
  /\bcopy\s*\(\s*[^\s)]/, // but not `d.copy()`
  /\b(?:os|Path\([^()]*\))\.replace\s*\(/, // but not `text.replace(`
  // `open(f, 'w')`, `p.open('w')`, `open(f, mode='wt')`, and `open(F, '>', $f)` in Perl
  /(?:,|\bopen\w*\s*\()\s*(?:mode\s*=\s*)?["'](?:(?:[wax][bt+]*|r[bt]*\+[bt]*)["']|\+?>)/,
  /\binplace\s*=|\bO_(?:WRONLY|RDWR)\b/,
  /\bsed["'\s,]+-\w*i/,
  /(?<![-=<>])>{1,2}\s*[~/.$]/, // `os.system("echo x > ~/.npmrc")`
];

export function codeChangesFiles(code: string): boolean {
  return FILE_CHANGES.some((change) => change.test(code));
}

/** `join(home, '.codex', 'hooks.json')` and `home / '.codex' / 'hooks.json'` as `'.codex/hooks.json'` */
export function joinPaths(code: string): string {
  return code.replace(/["'`]\s*[,+/]\s*["'`]/g, "/");
}
