/** Reading single words: which program a name stands for, and whether text names a package manager. */
import type { Word } from "../lexer.ts";

/** The names of package managers, as part of a regular expression. */
export const MANAGER_NAMES = [
  "npm|npx|pnpm|pnpx|yarn|bun|bunx|rush|rushx|corepack",
  String.raw`pip[\d.]*|pipx|uv|uvx|poetry|pdm`,
].join("|");
const MANAGER_MENTION = new RegExp(String.raw`(?:^|[^\w-])(?:${MANAGER_NAMES})(?:-cli\.js)?(?![\w-])`, "i");

/** Also finds a name with quotes inside, such as `n''pm`. */
export function mentionsPackageManager(text: string): boolean {
  return MANAGER_MENTION.test(text) || MANAGER_MENTION.test(text.replace(/["'\\`^]/g, ""));
}

/**
 * Extract the exact binary basename (lowercased, stripping directory & Windows exec extension,
 * preserving version numbers like `pip3.12`, `python3.12`, `py`, `corepack`).
 */
export function extractRawBinaryName(rawToken: string): string {
  const cleaned = rawToken.replace(/^\\+/, "");
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = cleaned.slice(lastSlash + 1).toLowerCase();
  return base.replace(/\.(cmd|exe|com|ps1|bat|sh|cjs|mjs|js)$/i, "");
}

/**
 * Extract normalized lowercase executable name for policy matching:
 * - Strips `@version` suffixes (e.g. `pnpm@9` -> `pnpm`)
 * - Normalizes versioned pip binaries (`pip3.12` -> `pip3`)
 * - Maps entry-point scripts (`npm-cli.js`, `yarn-4.1.0.cjs`)
 */
export function normalizeExecutableName(rawToken: string): string {
  const base = extractRawBinaryName(rawToken).replace(/(?<=.)@[0-9a-z._-]+$/i, "");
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
