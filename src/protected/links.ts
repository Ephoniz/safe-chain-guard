import fs from "node:fs";
import {
  isNative,
  isRemotePath,
  normalizeForComparison,
  pathRules,
  resolveLexically,
  withoutDevicePrefix,
} from "./paths.ts";

/** The file behind a path: links are followed, and the rest of the path may not exist yet. */

/** Links can point to each other. Windows gives up after 63 of them, and Linux after 40. */
const MAX_LINKS = 64;

/** Where a link points. Null for anything else, and undefined when nothing is there. */
function readLink(p: string): string | null | undefined {
  try {
    return fs.lstatSync(p).isSymbolicLink() ? fs.readlinkSync(p) : null;
  } catch {
    return undefined;
  }
}

/** The names below the root. */
function namesIn(p: string): string[] {
  const separator = process.platform === "win32" ? /[\\/]+/ : /\/+/;
  const { root } = pathRules(process.platform).parse(p);
  return p
    .slice(root.length)
    .split(separator)
    .filter((name) => name !== "" && name !== ".");
}

/** Goes down from a folder to the first link, or to the end when there is none (`link` is null). */
function walkToLink(start: string, names: string[]): { at: string; link: string | null; rest: string[] } {
  const { join, dirname } = pathRules(process.platform);
  let folder = start;
  const missing: string[] = [];
  for (const [i, name] of names.entries()) {
    if (name === "..") {
      if (missing.pop() === undefined) folder = dirname(folder);
      continue;
    }
    const next = join(folder, name);
    const link = missing.length === 0 ? readLink(next) : undefined;
    if (typeof link === "string") return { at: folder, link, rest: names.slice(i + 1) };
    if (link === null) folder = next;
    else missing.push(name);
  }
  return { at: join(folder, ...missing), link: null, rest: [] };
}

/**
 * Follows the links in an absolute path one by one, from the root down. Asking the system for the
 * whole path at once would open a network share behind a link, and Windows then sends the user's
 * credentials to it. Such a path is returned as soon as it shows up.
 */
export function followLinks(p: string): string {
  const { platform } = process;
  const rules = pathRules(platform);
  let folder = rules.parse(p).root;
  let names = namesIn(p);
  for (let links = 0; links < MAX_LINKS; links++) {
    const { at, link, rest } = walkToLink(folder, names);
    if (link === null) return at;
    const target = platform === "win32" ? withoutDevicePrefix(link) : link;
    if (isRemotePath(target, platform)) return rules.join(target, ...rest);
    folder = rules.isAbsolute(target) ? rules.parse(rules.resolve(at, target)).root : at;
    names = [...namesIn(target), ...rest];
  }
  return rules.join(folder, ...names);
}

/** The names as they are on disk: `C:\PROGRA~1` is `C:\Program Files`. For a path without links. */
function readNames(p: string): string {
  const rules = pathRules(process.platform);
  const missing: string[] = [];
  for (let existing = p; ; existing = rules.dirname(existing)) {
    try {
      return rules.join(fs.realpathSync.native(existing), ...missing);
    } catch {
      if (rules.dirname(existing) === existing) return p;
      missing.unshift(rules.basename(existing));
    }
  }
}

/** Follow symlinks, also when the file, its folder or the target of the link does not exist yet. */
export function resolveRealPathBestEffort(targetPath: string): string {
  const target = followLinks(targetPath);
  return isRemotePath(target, process.platform) ? target : readNames(target);
}

/** One form for every way to write a path, to compare files. */
export function normalizeTargetFilePath(
  rawPath: string,
  homeDir: string,
  cwd: string | undefined,
  platform: NodeJS.Platform,
): string {
  const target = resolveLexically(rawPath, { homeDir, cwd, platform });
  const canOpen = isNative(platform) && !isRemotePath(target, platform);
  return normalizeForComparison(canOpen ? resolveRealPathBestEffort(target) : target, platform);
}
