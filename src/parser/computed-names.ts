/** Program names that are only known when the shell runs them: `$p`, `n?m`, `n{p,x}m`. */
import type { Word } from "../lexer.ts";
import type { CommandFacts } from "./command-facts.ts";
import { mentionsPackageManager } from "./names.ts";
import { set } from "./programs.ts";

/** Unambiguous enough to matter when the program name is unknown. */
const INSTALL_VERBS = set("install ci dlx clean-install isntall");
const QUOTES = /["'\\`^]/g;
/** `${x}`, `$(x)`, backticks, `$x`. The shell puts something else in their place. */
const EXPANSION = /\$\{[^{}]*\}|\$\([^()]*\)|`(?:[^`\\]|\\[\s\S])*`|\$[\w@*#?$!-]+/g;

export function pointsToInstall(arg: string): boolean {
  return INSTALL_VERBS.has(arg.toLowerCase()) || mentionsPackageManager(arg);
}

/** Whether a program with a computed name may be a package manager. */
export function couldBeManager({ text, dynamic }: Word, args: string[], facts: CommandFacts): boolean {
  if (facts.variables.holdsManager || args.some(pointsToInstall)) return true;
  // In `'npm i x' | % { iex $_ }` it can be anything that the command names
  if (text === "$_" && facts.mentionsManager) return true;
  const name = text.replace(QUOTES, "");
  // `{npm,i,x}` becomes several words, and `n$(x)pm` can be `npm`
  const readings = [name.replace(/[{},]/g, " "), text.replace(EXPANSION, "").replace(QUOTES, "")];
  if (dynamic) readings.push(name.replace(/:?[-=+?]/g, " ")); // `${p:-npm}` has a default
  return readings.some(mentionsPackageManager);
}
