/** Reading single words: which program a name stands for, and whether text names a package manager. */
import type { Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";

/** The names of package managers, as part of a regular expression. */
export const MANAGER_NAMES = [...ALL_PACKAGE_MANAGERS, "corepack", String.raw`pip[\d.]+`].join("|");
const MANAGER_MENTION = new RegExp(String.raw`(?:^|[^\w-])(?:${MANAGER_NAMES})(?:-cli\.js)?(?![\w-])`, "i");

/** Also finds a name with quotes inside, such as `n''pm`, or split over two lines with a backslash. */
export function mentionsPackageManager(text: string): boolean {
  return MANAGER_MENTION.test(text) || MANAGER_MENTION.test(text.replace(/[\\`^]\r?\n|["'\\`^]/g, ""));
}

/** `npm` for `C:\x\NPM.cmd`: in lower case, without folder and extension. A version stays: `pip3.12`. */
export function baseName(text: string): string {
  const cleaned = text.replace(/^\\+/, "");
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = cleaned.slice(lastSlash + 1).toLowerCase();
  return base.replace(/\.(cmd|exe|com|ps1|bat|sh|cjs|mjs|js)$/i, "");
}

/** The name to look up in the lists: also without version (`pnpm@9`, `pip3.12`) and for `npm-cli.js`. */
export function normalizeExecutableName(text: string): string {
  const base = baseName(text).replace(/(?<=.)@[0-9a-z._-]+$/i, "");
  if (/^pip\d+(?:\.\d+)*$/.test(base)) return "pip3";
  if (base === "npm-cli" || base === "npx-cli") return base.slice(0, 3);
  if (/^yarn-(?:\d|berry|v?\d)/.test(base) || base === "yarnpkg") return "yarn";
  return base;
}

export function isPythonBinary(name: string): boolean {
  return /^(?:python|pythonw|pypy|py|pyw)[\d.]*t?(?:-dbg)?$/.test(name);
}

/** The text says in which folder the file is. A leading `\` is only the alias escape of `\npm`. */
export function hasPath(text: string): boolean {
  return /[\\/]/.test(text.replace(/^\\+/, "")) || /^[a-zA-Z]:/.test(text);
}

/** A loop, because `/[\\/]+$/` reads a long row of slashes again from each one of them. */
export function withoutTrailingSlashes(path: string): string {
  let end = path.length;
  while (end > 0 && /[\\/]/.test(path.charAt(end - 1))) end--;
  return path.slice(0, end);
}

/** The shell replaces part of the word before use, so its real value is not known here. */
export function isComputed(word: Word): boolean {
  return word.dynamic || word.glob;
}
