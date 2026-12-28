import { DIRECT_EXEC_TOOLS, MANAGERS, type PackageManager, set } from "./managers.ts";

/** Which word of a command line is the command, and whether that command installs something. */

const HELP_OPTIONS = set("-v -V --version -h --help");

export function isHelpOrVersionOnly(args: string[]): boolean {
  return args.length > 0 && args.every((arg) => HELP_OPTIONS.has(arg));
}

/** What the next word is: the command, the value of an option, or one of the two. */
type NextWord = "command" | "value" | "unsure";

function wordAfterOption(tool: string, option: string): NextWord {
  const name = option.toLowerCase();
  if (name.includes("=")) return "command";
  const manager = MANAGERS.get(tool);
  // `-C` takes a value in every tool, also where `-c` does not exist
  if (option === "-C" || manager?.valueOptions.has(name)) return "value";
  return name.startsWith("--no-") || manager?.switches.has(name) ? "command" : "unsure";
}

interface Candidate {
  /** The word in lower case. */
  word: string;
  index: number;
  /** False after an option that nobody knows: the word may be its value. */
  certain: boolean;
}

/**
 * The words that may be the command. More than one when unknown options come before it. They are
 * looked up one at a time: most callers stop at the first.
 */
function* commandCandidates(tool: string, args: string[]): Generator<Candidate> {
  let next: NextWord = "command";
  for (const [index, arg] of args.entries()) {
    if (next === "value") {
      next = "command";
    } else if (arg === "--") {
      const word = args[index + 1];
      if (word !== undefined) yield { word: word.toLowerCase(), index: index + 1, certain: true };
      return;
    } else if (arg.startsWith("-") && arg.length > 1) {
      next = wordAfterOption(tool, arg);
    } else {
      const certain = next === "command";
      yield { word: arg.toLowerCase(), index, certain };
      if (certain) return;
      next = "command";
    }
  }
}

function firstCandidate(tool: string, args: string[]): Candidate | undefined {
  const [first] = commandCandidates(tool, args);
  return first;
}

export function subcommandIndex(tool: string, args: string[]): number {
  return firstCandidate(tool, args)?.index ?? -1;
}

/** Commands that take the name of a program: `npx foo`, `uv tool run foo`. */
const LAUNCHERS = new Set([
  ...["npx", "pnpx", "bunx", "uvx", "rushx", "pipx run", "uv run", "uv tool run"],
  ...["pnpm dlx", "pnpm exec", "pnpm create", "yarn dlx", "yarn create", "bun x", "bun create"],
]);

const READS_OPTIONS_LIKE: ReadonlyMap<string, string> = new Map([
  ["npx", "npm"],
  ["pnpx", "pnpm"],
  ["bunx", "bun"],
  ["uvx", "uv"],
]);

/**
 * The arguments that the tool reads itself. In `uv run pytest -f` that is `run`: the rest is for the
 * program. When an unknown option makes it unclear where the program is, more arguments count.
 */
export function ownArguments(tool: string, args: string[]): string[] {
  const optionsOf = READS_OPTIONS_LIKE.get(tool) ?? tool;
  let command = tool;
  let rest = args;
  while (command.split(" ").length <= 3) {
    const next = [...commandCandidates(optionsOf, rest)].find((candidate) => candidate.certain);
    if (!next) break;
    const before = args.length - rest.length + next.index;
    if (LAUNCHERS.has(command)) return args.slice(0, before);
    command += ` ${next.word}`;
    rest = args.slice(before + 1);
  }
  const end = args.indexOf("--");
  return end === -1 ? args : args.slice(0, end);
}

/** Tools where `init vite` downloads `create-vite`. Without a name, `init` only writes a file. */
const INIT_FETCHES_TEMPLATE = set("npm pnpm yarn bun");

/** Commands that need more than a list of words. Each function gets the arguments after the command. */
type ArgumentReader = (rest: string[], knownOnly: boolean) => string | null;

/** `npm pkg set scripts.postinstall=...` runs at the next install. */
const npmPkg: ArgumentReader = (rest) => {
  const sets = firstCandidate("npm", rest)?.word === "set";
  return sets && rest.some((arg) => /scripts/i.test(arg)) ? "pkg set scripts" : null;
};

/** `pnpm recursive add x` */
const pnpmRecursive: ArgumentReader = (rest, knownOnly) => detectSubcommand("pnpm", rest, knownOnly);

/** `yarn workspace web add x` */
const yarnWorkspace: ArgumentReader = (rest, knownOnly) => {
  const workspace = firstCandidate("yarn", rest);
  return workspace ? detectSubcommand("yarn", rest.slice(workspace.index + 1), knownOnly) : null;
};

/** `yarn workspaces focus` and `yarn workspaces foreach -A add x` */
const yarnWorkspaces: ArgumentReader = (rest) => {
  if (firstCandidate("yarn", rest)?.word === "focus") return "workspaces focus";
  const words = rest.slice(1).map((arg) => arg.toLowerCase());
  return words.find((word) => MANAGERS.get("yarn")?.installs.has(word)) ?? null;
};

const ARGUMENT_READERS: ReadonlyMap<string, ArgumentReader> = new Map([
  ["npm pkg", npmPkg],
  ["pnpm recursive", pnpmRecursive],
  ["pnpm multi", pnpmRecursive],
  ["pnpm m", pnpmRecursive],
  ["yarn workspace", yarnWorkspace],
  ["yarn workspaces", yarnWorkspaces],
]);

/** The words that make this command an install (`add`, `audit fix`), or null. */
function installingWords(
  tool: string,
  manager: PackageManager,
  command: string,
  rest: string[],
  knownOnly: boolean,
): string | null {
  const next = firstCandidate(tool, rest)?.word;
  if (INIT_FETCHES_TEMPLATE.has(tool) && (command === "init" || command === "innit"))
    return next ? "init" : null;

  const secondWords = manager.installsWith?.get(command);
  if (secondWords) return next && secondWords.has(next) ? `${command} ${next}` : null;

  const readArguments = ARGUMENT_READERS.get(`${tool} ${command}`);
  if (readArguments) return readArguments(rest, knownOnly);

  if (manager.installs.has(command)) return command;
  const isUnknown = manager.harmless !== undefined && !manager.harmless.has(command);
  return isUnknown && !knownOnly ? command : null;
}

/**
 * The installing command, or null when the call fetches nothing.
 * `knownOnly`: do not count unknown commands. For words of another program, which may mean anything.
 */
export function detectSubcommand(tool: string, args: string[], knownOnly = false): string | null {
  if (isHelpOrVersionOnly(args)) return null;
  if (DIRECT_EXEC_TOOLS.has(tool)) return knownOnly && args.length === 0 ? null : "exec";
  const manager = MANAGERS.get(tool);
  if (!manager) return null;
  // `yarn` alone installs the project
  if (!firstCandidate(tool, args)) return tool === "yarn" && !knownOnly ? "install" : null;
  for (const { word, index, certain } of commandCandidates(tool, args)) {
    const found = installingWords(tool, manager, word, args.slice(index + 1), knownOnly || !certain);
    if (found) return found;
  }
  return null;
}
