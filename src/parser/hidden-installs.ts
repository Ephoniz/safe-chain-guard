/** Installs behind something that cannot be rewritten: unknown wrappers, launchers and computed names. */
import { type Dialect, lex, type Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS, detectSubcommand } from "../tools.ts";
import type { CommandFacts } from "./command-facts.ts";
import { quote } from "./findings.ts";
import {
  extractRawBinaryName,
  isComputed,
  mentionsPackageManager,
  normalizeExecutableName,
} from "./names.ts";
import { readCall, type StartedCall } from "./program-call.ts";
import {
  ALIAS_MAKERS,
  INERT,
  LAUNCHERS,
  OPAQUE_LAUNCHERS,
  POSIX_SHELLS,
  POWERSHELLS,
  set,
} from "./programs.ts";

// Looking at every word against every other one would take too long, so the search is cut short:
/** After this many words the name of a package manager is enough to count as an install. */
const WORDS_READ_WITH_CARE = 40;
/** After this many words a mention anywhere in the command is enough. */
const WORDS_READ = 2000;
/** Longer words are not read as command text. */
const MAX_SCRIPT_LENGTH = 4000;

/** Words of an unknown program that read as an install: `setsid npm install x`. */
export function findHiddenInstall(words: Word[], dialect: Dialect, facts: CommandFacts): string | null {
  for (const [at, { text }] of words.entries()) {
    const tool = normalizeExecutableName(text);
    let found: string | null = null;
    if (ALL_PACKAGE_MANAGERS.has(tool)) {
      found = at < WORDS_READ_WITH_CARE ? readHiddenCall(tool, words.slice(at + 1)) : tool;
    } else {
      const isTooFar = at >= WORDS_READ && facts.mentionsManager;
      found = isTooFar ? "a package manager" : findInstallInScript(text, dialect, facts);
    }
    if (found) return found;
  }
  return null;
}

/** `npm install`, when the words after `npm` read as an install. */
function readHiddenCall(tool: string, following: Word[]): string | null {
  const [next] = following;
  if (next && isComputed(next)) return `${tool} ${next.raw}`;
  const args = following.flatMap((word) => word.text.split(/[\s,]+/)).filter(Boolean);
  const subcommand = detectSubcommand(tool, args, true);
  return subcommand && `${tool} ${subcommand}`;
}

const SCRIPT_SHELLS = set("sh bash zsh dash ksh ash");

/** One argument with a whole command in it: `watch 'npm install x'`, `env -S'npm i x'`. */
function findInstallInScript(word: string, dialect: Dialect, facts: CommandFacts): string | null {
  const script = word.replace(/^-S/, "");
  if (!/\s/.test(script) || script.length >= MAX_SCRIPT_LENGTH || !mentionsPackageManager(script))
    return null;
  for (const segment of lex(script, dialect).segments) {
    const { name, args, argTexts } = readCall(segment, dialect, facts.folders);
    const subcommand = ALL_PACKAGE_MANAGERS.has(name) ? detectSubcommand(name, argTexts, true) : null;
    if (subcommand) return `${name} ${subcommand}`;
    const nested = SCRIPT_SHELLS.has(name) ? findHiddenInstall(args, dialect, facts) : null;
    if (nested) return nested;
  }
  return null;
}

/** Unambiguous enough to matter when the program name is unknown. */
const INSTALL_VERBS = set("install ci dlx clean-install isntall");

/** Whether a program with a computed name (`$p`, `n?m`) may be a package manager. */
export function couldBeManager(program: Word, args: string[], facts: CommandFacts): boolean {
  if (facts.variables.holdsManager) return true;
  const { text } = program;
  if (mentionsPackageManager(withoutExpansions(text).replace(/[{},]/g, " "))) return true;
  if (args.some((arg) => INSTALL_VERBS.has(arg.toLowerCase()) || mentionsPackageManager(arg))) return true;
  // The default in `${p:-npm}`
  if (program.dynamic && mentionsPackageManager(text.replace(/:?[-=+?]/g, " "))) return true;
  if (!program.glob) return false;
  return globFitsManager(text, args.length > 0) ?? facts.mentionsManager;
}

/** `n${x}pm` without the part that is only known when it runs, and without quotes. */
function withoutExpansions(text: string): string {
  return text
    .replace(/\$(?:\{[^}]{0,300}\}|\([^)]{0,300}\)|[\w@*#?$!-]+)|`[^`]{0,300}`/g, "")
    .replace(/["'\\`^]/g, "");
}

/** Null when the glob cannot be read as a pattern. */
function globFitsManager(glob: string, hasArguments: boolean): boolean | null {
  const pattern = extractRawBinaryName(glob)
    .replace(/[.+^$()|\\]/g, "\\$&")
    .replace(/\[[^\]]{0,100}\]|\?/g, ".")
    .replace(/\*+/g, ".*"); // `**` as `.*.*` would be tried in every possible way
  try {
    const names = new RegExp(`^${pattern}$`, "i");
    return hasArguments && [...ALL_PACKAGE_MANAGERS].some((manager) => names.test(manager));
  } catch {
    return null;
  }
}

/** Why an unknown program cannot be allowed. Null when nothing points to an install. */
export function findUnverifiedWrapper(call: StartedCall, facts: CommandFacts): string | null {
  const { name, program, args, segment } = call;
  if (INERT.has(name) || name === "command") return null;
  const hidden = findHiddenInstall(segment.words, "bash", facts);
  if (hidden) {
    return `Unmodeled wrapper '${program.text}' around '${hidden}' cannot be safely verified or rewritten.`;
  }
  const computed = LAUNCHERS.has(name) ? findComputedManager(args, facts) : undefined;
  if (computed) {
    return `The program name ${quote(computed.raw)} cannot be verified next to a package install.`;
  }
  return OPAQUE_LAUNCHERS.has(name) ? findOpaqueLaunch(call, facts) : null;
}

/** `xargs $p install x`: only the first words can be the program. */
function findComputedManager(args: Word[], facts: CommandFacts): Word | undefined {
  const texts = args.map((arg) => arg.text);
  return args
    .slice(0, 20)
    .find((arg, at) => isComputed(arg) && couldBeManager(arg, texts.slice(at + 1, at + 20), facts));
}

/** `xargs npm` and `alias x=npm` name a package manager, but not what it will do. */
function findOpaqueLaunch(
  { name, program, argTexts, segment }: StartedCall,
  facts: CommandFacts,
): string | null {
  const names = segment.words
    .slice(1)
    .map((word) => normalizeExecutableName(word.text.replace(/^[\w-]+=/, "")));
  const manager = names.findIndex((candidate) => ALL_PACKAGE_MANAGERS.has(candidate));
  const startsManager = ALIAS_MAKERS.has(name)
    ? manager >= 0 || mentionsPackageManager(argTexts.join(" "))
    : manager >= 0 && manager === names.length - 1;
  if (startsManager) return `Unmodeled wrapper '${program.text}' cannot be safely verified or rewritten.`;
  const startsShell = names.some((candidate) => POSIX_SHELLS.has(candidate) || POWERSHELLS.has(candidate));
  return startsShell && facts.mentionsManager
    ? `'${program.text}' starts a shell next to a package manager command.`
    : null;
}

/** Subcommands of package managers that start another program. */
const RUNNERS = set("run run-script exec workspace node explore");

/** `npm run npm install x` and `poetry run pip install x`: the second one does not go through a shim. */
export function findInstallBehindManager(
  { name: tool, args }: StartedCall,
  subcommandAt: number,
  facts: CommandFacts,
): string | null {
  const subcommand = args[subcommandAt]?.text.toLowerCase();
  if (subcommand === undefined || (tool !== "yarn" && !RUNNERS.has(subcommand))) return null;
  const hidden = findHiddenInstall(args.slice(subcommandAt + 1), "bash", facts);
  if (!hidden) return null;
  return tool === "poetry" || tool === "pdm"
    ? `'${tool} run ${hidden}' uses the virtualenv's own tool, not Safe Chain. Use '${tool} add' instead.`
    : `'${hidden}' behind '${tool} ${subcommand}' cannot be safely wrapped.`;
}
