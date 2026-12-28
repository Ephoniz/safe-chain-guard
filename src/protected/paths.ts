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

/** Without a platform or a home folder, the ones of this computer. */
export function withThisComputer<T extends Partial<PathContext>>(context: T): T & PathContext {
  const { platform = process.platform, homeDir = os.homedir() } = context;
  return { ...context, platform, homeDir };
}

/** The path functions of a platform, which may not be the one we run on. */
export const pathRules = (platform: NodeJS.Platform): path.PlatformPath =>
  platform === "win32" ? path.win32 : path.posix;

/** Only paths of the platform we run on can be looked up on disk. */
export const isNative = (platform: NodeJS.Platform): boolean => platform === process.platform;

/** Network shares and device paths: opening one can send the user's credentials to another host. */
export function isRemotePath(p: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" && /^[\\/]{2}[^\\/]/.test(p);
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

/** `\\?\C:\x` is `C:\x`, and `\\?\UNC\host` is `\\host`. */
export function withoutDevicePrefix(p: string): string {
  return p.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, "\\\\").replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, "");
}

/** `/c/x`, `/mnt/c/x` and `/cygdrive/c/x` all mean `C:\x`. */
function toDrivePath(text: string): string {
  let p = withoutDevicePrefix(text);
  if (!isRemotePath(p, "win32")) p = p.replace(/^\/(?:mnt\/|cygdrive\/)?([A-Za-z])(?=\/|$)/, "$1:");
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

/** Absolute form of a path, with `..` and links as they were written. */
export function toAbsolute(rawPath: string, { platform, homeDir, cwd }: PathContext): string {
  const written = fileUrlToPath(expandHome(rawPath.trim(), homeDir), platform);
  const p = platform === "win32" ? toDrivePath(written) : written;
  const folder = cwd ? expandHome(cwd, homeDir) : process.cwd();
  if (pathRules(platform).isAbsolute(p)) return p;
  // `C:x` is a path in the current folder of another drive
  return platform === "win32" ? path.win32.resolve(folder, p) : `${folder}/${p}`;
}

/** Absolute form of a path as the tool will read it, without touching the file system. */
export function resolveLexically(rawPath: string, ctx: PathContext): string {
  // `..` first, as Windows does; names are cleaned afterwards
  const absolute = pathRules(ctx.platform).resolve(toAbsolute(rawPath, ctx));
  return ctx.platform === "win32" ? cleanWindowsNames(absolute) : absolute;
}
