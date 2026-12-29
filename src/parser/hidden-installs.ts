/** Installs behind something that cannot be rewritten: unknown wrappers, launchers and aliases. */
import { lex, type Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS, detectSubcommand } from "../tools.ts";
import { codeRunsInstall } from "./code.ts";
import type { CommandFacts } from "./command-facts.ts";
import { couldBeManager, pointsToInstall } from "./computed-names.ts";
import { quote } from "./findings.ts";
import { launcher } from "./launchers.ts";
import { isComputed, mentionsPackageManager, normalizeExecutableName } from "./names.ts";
import { readCall, type StartedCall, startedBy } from "./program-call.ts";
import { INTERPRETERS, NOT_SEARCHED, SHELLS, set } from "./programs.ts";

/** After this many names of package managers in one command, the next one counts as an install. */
const MANAGERS_READ_WITH_CARE = 40;

/** Words of an unknown program that read as an install: `setsid npm install x`. */
export function findHiddenInstall(words: Word[], facts: CommandFacts): string | null {
  let managers = 0;
  let startsFiles = false;
  for (const [at, { text }] of words.entries()) {
    const tool = normalizeExecutableName(text);
    startsFiles ||= startsFile(tool);
    let found: string | null;
    if (ALL_PACKAGE_MANAGERS.has(tool) && (startsFiles || !isSourceFile(text))) {
      managers++;
      found = managers > MANAGERS_READ_WITH_CARE ? tool : readHiddenCall(tool, words.slice(at + 1), facts);
    } else {
      found = findInstallInScript(text, facts);
    }
    if (found) return found;
  }
  return null;
}

/** It may run the file that is named after it: `setsid node npm-cli.js`. */
function startsFile(name: string): boolean {
  const { runsWords, hidesArguments } = launcher(name);
  return runsWords || hidesArguments || INTERPRETERS.has(name) || SHELLS.has(name);
}

/** `eslint src/yarn.js` reads a file, but `npm-cli.js` and `yarn-4.1.0.cjs` are package managers. */
function isSourceFile(text: string): boolean {
  return /\.(?:[cm]?js|sh)$/i.test(text) && !/(?:-cli|yarn-[\d.]+)\.[cm]?js$/i.test(text);
}

/** `npm install`, when the words after `npm` read as an install. */
function readHiddenCall(tool: string, following: Word[], { budget }: CommandFacts): string | null {
  // `npm $x`, `Start-Process npm -ArgumentList $x`
  const next = following.find((word) => !word.text.startsWith("-"));
  if (next && isComputed(next)) return `${tool} ${next.raw}`;
  budget.spendOnSubcommand(following.length);
  const args = following.flatMap((word) => word.text.split(/[\s,]+/)).filter(Boolean);
  const subcommand = detectSubcommand(tool, args, true);
  return subcommand && `${tool} ${subcommand}`;
}

/** One argument with a whole command in it: `watch 'npm install x'`, `env -S'npm i x'`. */
function findInstallInScript(word: string, facts: CommandFacts): string | null {
  const script = word.replace(/^(?:-S|--?[\w-]+=)/, "");
  if (!/\s/.test(script) || !mentionsPackageManager(script)) return null;
  facts.budget.spendOnReading(script);
  for (const segment of lex(script, "bash").segments) {
    const { name, args, argTexts } = readCall(segment, "bash", facts.folders);
    const subcommand = ALL_PACKAGE_MANAGERS.has(name) ? detectSubcommand(name, argTexts, true) : null;
    if (subcommand) return `${name} ${subcommand}`;
    const nested = SHELLS.has(name) || launcher(name).runsWords ? findHiddenInstall(args, facts) : null;
    if (nested) return nested;
  }
  return null;
}

/** `npm run build`, but not `C:\Program Files\nodejs\npm.cmd` */
const isCommand = (value: string): boolean =>
  /\s/.test(value) && !ALL_PACKAGE_MANAGERS.has(normalizeExecutableName(value));

/** What a script does with `$npm`, apart from installs. */
const HARMLESS_CALL = /^(?:run|test|start|list|-v|--version)$/;

/**
 * Whether a program with a computed name may run an install: `$p install x`, or `$cmd` with a whole command
 * in it. Plain values are read as if they were written there. Otherwise a name that comes near is enough.
 */
export function mayBeInstall({ program, args, argTexts }: StartedCall, facts: CommandFacts): boolean {
  const values = facts.variables.valuesOf(program.text);
  const isHarmless = HARMLESS_CALL.test(argTexts[0] ?? "");
  if (values.length === 0 || args.some(isComputed) || !(isHarmless || values.every(isCommand))) {
    return couldBeManager(program, argTexts, facts);
  }
  // All together too: `$cmd = "npm --prefix web"; $cmd += " install x"`
  return [...values, values.join(" ")].some((value) => {
    const command = [value, ...argTexts].join(" ");
    facts.budget.spendOnReading(command);
    if (codeRunsInstall(command)) return true;
    return lex(command, "bash").segments.some(({ words }) => findHiddenInstall(words, facts) !== null);
  });
}

/** Why an unknown program cannot be allowed. Null when nothing points to an install. */
export function findUnverifiedWrapper(call: StartedCall, facts: CommandFacts): string | null {
  const { name, program, args, segment } = call;
  const { runsWords, hidesArguments } = launcher(name);
  if (name === "command" || startsReader(call)) return null;
  const hidden = findHiddenInstall(NOT_SEARCHED.has(name) ? startedByReader(call) : segment.words, facts);
  if (hidden) {
    return `Unmodeled wrapper '${program.text}' around '${hidden}' cannot be safely verified or rewritten.`;
  }
  const computed = runsWords ? findComputedManager(args, facts) : undefined;
  if (computed) {
    return `The program name ${quote(computed.raw)} cannot be verified next to a package install.`;
  }
  return hidesArguments ? findOpaqueLaunch(call, facts) : null;
}

/** `xargs -0 -n 1 grep npm`: what follows the reader is only text. */
const startsReader = (call: StartedCall): boolean => NOT_SEARCHED.has(startedBy(call)?.name ?? "");

/** `git submodule foreach npm install`, `nix develop -c npm install`: the words from the option on. */
function startedByReader({ name, args }: StartedCall): Word[] {
  const { startsAfter } = launcher(name);
  const at = args.findIndex((arg) => startsAfter?.test(arg.text));
  return at < 0 ? [] : args.slice(at);
}

/** `xargs $p install x` */
function findComputedManager(args: Word[], facts: CommandFacts): Word | undefined {
  const lastClue = args.findLastIndex((arg) => pointsToInstall(arg.text));
  return args.find((arg, at) => {
    if (!isComputed(arg)) return false;
    facts.budget.spend(0.1);
    return at < lastClue || couldBeManager(arg, at < args.length - 1 ? [""] : [], facts);
  });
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
  const startsManager = launcher(name).makesAlias
    ? manager >= 0 || mentionsPackageManager(argTexts.join(" "))
    : manager >= 0 && manager === names.length - 1;
  if (startsManager) return `Unmodeled wrapper '${program.text}' cannot be safely verified or rewritten.`;
  const startsShell = names.some((candidate) => SHELLS.has(candidate));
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
  const hidden = findHiddenInstall(args.slice(subcommandAt + 1), facts);
  if (!hidden) return null;
  return tool === "poetry" || tool === "pdm"
    ? `'${tool} run ${hidden}' uses the virtualenv's own tool, not Safe Chain. Use '${tool} add' instead.`
    : `'${hidden}' behind '${tool} ${subcommand}' cannot be safely wrapped.`;
}
