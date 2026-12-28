import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Different ways to write a path, brought to one form that can be compared. */

export interface PathContext {
  platform: NodeJS.Platform;
  homeDir: string;
  cwd?: string;
  /** Safe Chain root when it is not `~/.safe-chain`. */
  safeChainRoot?: string;
  guardRootDir?: string;
  nodeExecPath?: string;
}

export function defaultPathContext(overrides: Partial<PathContext> = {}): PathContext {
  return { platform: process.platform, homeDir: os.homedir(), ...overrides };
}

/** The path functions of a platform, which may not be the one we run on. */
export const pathRules = (platform: NodeJS.Platform): path.PlatformPath =>
  platform === "win32" ? path.win32 : path.posix;

/** Only paths of the platform we run on can be looked up on disk. */
export const isNative = (platform: NodeJS.Platform): boolean => platform === process.platform;

/** Network shares and device paths: opening one can send the user's credentials to another host. */
export function isRemotePath(p: string): boolean {
  return /^[\\/]{2}[^\\/]/.test(p);
}

/** Comparison form: what the file system treats as the same name must compare equal. */
export function normalizeForComparison(p: string, platform: NodeJS.Platform): string {
  const rules = pathRules(platform);
  const resolved = (rules.isAbsolute(p) ? rules.resolve(p) : path.resolve(p)).replace(/(?<=.)[\\/]+$/, "");
  if (platform === "win32") return resolved.toLowerCase();
  // Default macOS volumes ignore case and fold compatibility letters
  return platform === "darwin" ? resolved.normalize("NFKC").toLowerCase() : resolved;
}

/** `~`, `$HOME`, `${HOME}`, `$env:USERPROFILE` or `%USERPROFILE%` at the start of a path. */
const HOME_AT_START = /^(?:~|\$\{HOME\}|\$HOME|\$\{?env:(?:USERPROFILE|HOME)\}?|%USERPROFILE%)(?=[\\/]|$)/i;

export function expandHome(raw: string, homeDir: string): string {
  return raw.replace(HOME_AT_START, () => homeDir);
}

function fileUrlToPath(text: string, platform: NodeJS.Platform): string {
  if (!/^file:\/\//i.test(text)) return text;
  const p = decodeURIComponent(text.replace(/^file:\/\/(?:localhost)?/i, ""));
  return platform === "win32" ? p.replace(/^\/(?=[A-Za-z]:)/, "") : p;
}

/** `\\?\C:\x`, `/c/x`, `/mnt/c/x` and `/cygdrive/c/x` all mean `C:\x`. `\\?\UNC\host` is `\\host`. */
function toDrivePath(text: string): string {
  let p = text.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, "\\\\").replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, "");
  if (!isRemotePath(p)) p = p.replace(/^\/(?:mnt\/|cygdrive\/)?([A-Za-z])(?=\/|$)/, "$1:");
  return /^[A-Za-z]:$/.test(p) ? `${p}\\` : p;
}

/** Windows ignores dots and spaces at the end of a name, and `name::$DATA` is the file `name`. */
function cleanWindowsNames(p: string): string {
  const { root } = path.win32.parse(p);
  const names = p
    .slice(root.length)
    .split("\\")
    .map((name) => name.replace(/:.*$/, "").replace(/[. ]+$/, ""));
  return root + names.filter(Boolean).join("\\");
}

/** Absolute form of a path as the tool will read it, without touching the file system. */
export function resolveLexically(rawPath: string, ctx: PathContext): string {
  const { platform, homeDir, cwd } = ctx;
  const written = fileUrlToPath(expandHome(rawPath.trim(), homeDir), platform);
  const p = platform === "win32" ? toDrivePath(written) : written;

  const rules = pathRules(platform);
  const folder = cwd ? expandHome(cwd, homeDir) : process.cwd();
  // `..` first, as Windows does; names are cleaned afterwards
  const absolute = rules.isAbsolute(p) ? rules.resolve(p) : rules.resolve(folder, p);
  return platform === "win32" ? cleanWindowsNames(absolute) : absolute;
}

/** Where a path stops existing. */
interface ExistingPart {
  /** The longest part that exists. It may be a link that points nowhere. */
  existing: string;
  /** The names after it. */
  missing: string[];
  linkTarget: string | null;
}

function findExistingPart(p: string): ExistingPart {
  const missing: string[] = [];
  let existing = p;
  while (path.dirname(existing) !== existing) {
    try {
      const linkTarget = fs.lstatSync(existing).isSymbolicLink() ? fs.readlinkSync(existing) : null;
      return { existing, missing, linkTarget };
    } catch {
      missing.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
  return { existing, missing, linkTarget: null };
}

function realPathOrNull(p: string): string | null {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return null;
  }
}

/** Links that point to each other must not keep us busy. */
const MAX_LINKS = 40;

/** Follow symlinks, also when the file, its folder or the target of the link does not exist yet. */
export function resolveRealPathBestEffort(targetPath: string): string {
  let current = targetPath;
  for (let links = 0; links < MAX_LINKS; links++) {
    const real = realPathOrNull(current);
    if (real !== null) return real;
    const { existing, missing, linkTarget } = findExistingPart(current);
    if (linkTarget === null) {
      const folder = realPathOrNull(existing);
      return folder === null ? current : path.join(folder, ...missing);
    }
    current = path.join(path.resolve(path.dirname(existing), linkTarget), ...missing);
  }
  return current;
}

export function normalizeTargetFilePath(
  rawPath: string,
  homeDir: string,
  cwd: string | undefined,
  platform: NodeJS.Platform,
): string {
  const lexical = resolveLexically(rawPath, { homeDir, cwd, platform });
  const canOpen = isNative(platform) && !isRemotePath(lexical);
  return normalizeForComparison(canOpen ? resolveRealPathBestEffort(lexical) : lexical, platform);
}
