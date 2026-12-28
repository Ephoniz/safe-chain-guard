/** Program names that are only known when the shell runs them: `$p`, `n?m`, `n{p,x}m`. */
import type { Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
import type { CommandFacts } from "./command-facts.ts";
import { baseName, mentionsPackageManager } from "./names.ts";
import { set } from "./programs.ts";
import type { WorkBudget } from "./work-budget.ts";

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
  const unquoted = text.replace(QUOTES, "");
  // `{npm,i,x}` becomes several words, and `${p:-npm}` has a default
  if (mentionsPackageManager(unquoted.replace(/[{},]/g, " "))) return true;
  if (dynamic && mentionsPackageManager(unquoted.replace(/:?[-=+?]/g, " "))) return true;
  if (mentionsPackageManager(replaceNested(unquoted, EXPANSION, "", facts.budget))) return true;
  const withWildcards = replaceNested(text, EXPANSION, "*", facts.budget).replace(/\{[^{}]*\}/g, "*");
  const pattern = baseName(withWildcards.replace(QUOTES, ""));
  // `$p` can be anything, and nearly always is something else. A real `*` stands for a file
  const saysNothing = /[$`{]/.test(text) && /^(?:[*?]|\[[^\][]*\])*$/.test(pattern);
  return args.length > 0 && !saysNothing && fitsManager(pattern);
}

/** From the inside out: `${a:-${b}}`. */
function replaceNested(text: string, pattern: RegExp, replacement: string, budget: WorkBudget): string {
  let before = "";
  let now = text;
  while (now !== before) {
    budget.spend(now.length / 100);
    before = now;
    now = before.replace(pattern, replacement);
  }
  return now;
}

/** Whether a pattern with `*`, `?` and `[...]` can stand for the name of a package manager. */
function fitsManager(pattern: string): boolean {
  const parts = pattern.match(/\*+|\[[^\][]+\]|[\s\S]/g) ?? [];
  if (parts.filter((part) => !part.startsWith("*")).length > LONGEST_NAME) return false;
  const letters = parts.map((part) => {
    if (part.startsWith("*")) return ".*";
    return part === "?" || part.length > 1 ? "." : part.replace(/\W/g, "\\$&");
  });
  const names = new RegExp(`^${letters.join("")}$`);
  return [...ALL_PACKAGE_MANAGERS].some((name) => names.test(name));
}

const LONGEST_NAME = Math.max(...[...ALL_PACKAGE_MANAGERS].map((name) => name.length));
