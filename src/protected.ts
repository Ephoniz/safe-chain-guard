import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** One list of protected files for edit tools, shell commands and redirections. */

export interface PathContext {
  platform: NodeJS.Platform;
  homeDir: string;
  cwd?: string;
  /** Safe Chain root when it is not `~/.safe-chain`. */
  safeChainRoot?: string;
  guardRootDir?: string;
  nodeExecPath?: string;
}

export type ProtectedKind = "safe-chain" | "hook-config" | "project-config" | "guard" | "node" | "remote";

export interface PathHit {
  kind: ProtectedKind;
  /** `inside`: the path is protected. `ancestor`: it is a folder that holds something protected. */
  relation: "inside" | "ancestor";
}

const PROJECT_FILES =
  /(?:^|[\\/])(?:(?:\.agents?|_agents?|\.codex)[\\/]hooks\.json|\.codex[\\/]config\.toml|\.claude[\\/]settings(?:\.local)?\.json|\.npmrc|\.yarnrc(?:\.yml)?|pip\.conf|pip\.ini|\.pypirc|uv\.toml|bunfig\.toml|poetry\.toml|pdm\.toml|\.pdm\.toml|\.aikido)$/i;

/** Used when a path holds a variable that cannot be resolved. */
export const PROTECTED_FRAGMENT =
  /\.safe-ch|\.claude[\\/]+settings|\.gemini[\\/]+config|\.codex[\\/]+(?:hooks\.json|config\.toml)|\.aikido[\\/]/i;

const isNative = (platform: NodeJS.Platform): boolean => platform === process.platform;
const lib = (platform: NodeJS.Platform): path.PlatformPath => (platform === "win32" ? path.win32 : path.posix);

export function defaultPathContext(overrides: Partial<PathContext> = {}): PathContext {
  return { platform: process.platform, homeDir: os.homedir(), ...overrides };
}

/** Comparison form: what the file system treats as the same name must compare equal. */
export function normalizeForComparison(p: string, platform: NodeJS.Platform): string {
  const P = lib(platform);
  const resolved = (P.isAbsolute(p) ? P.resolve(p) : path.resolve(p)).replace(/(?<=.)[\\/]+$/, "");
  if (platform === "win32") return resolved.toLowerCase();
  // Default macOS volumes ignore case and fold compatibility letters
  return platform === "darwin" ? resolved.normalize("NFKC").toLowerCase() : resolved;
}

/** Network shares and device paths: opening one can send the user's credentials to another host. */
function isRemotePath(p: string): boolean {
  return /^[\\/]{2}[^\\/]/.test(p);
}

/** Resolve symlinks, including links whose target does not exist yet and missing leaf folders. */
export function resolveRealPathBestEffort(targetPath: string): string {
  let current = targetPath;
  for (let hops = 0; hops < 40; hops++) {
    try {
      return fs.realpathSync.native(current);
    } catch {
      // Something on the way does not exist: resolve what does
    }
    const parts: string[] = [];
    let base = current;
    let link: string | null = null;
    while (path.dirname(base) !== base) {
      try {
        if (fs.lstatSync(base).isSymbolicLink()) link = fs.readlinkSync(base);
        break;
      } catch {
        parts.unshift(path.basename(base));
        base = path.dirname(base);
      }
    }
    if (link === null) {
      try {
        return path.join(fs.realpathSync.native(base), ...parts);
      } catch {
        return current;
      }
    }
    current = path.join(path.resolve(path.dirname(base), link), ...parts);
  }
  return current;
}

function expandHome(raw: string, homeDir: string): string {
  const rest = /^(?:~|\$\{HOME\}|\$HOME|\$\{?env:(?:USERPROFILE|HOME)\}?|%USERPROFILE%)(?=[\\/]|$)/i.exec(raw);
  return rest ? homeDir + raw.slice(rest[0].length) : raw;
}

/** Absolute form of a path as the tool will read it, without touching the file system. */
function resolveLexically(rawPath: string, ctx: PathContext): string {
  const P = lib(ctx.platform);
  let p = expandHome(rawPath.trim(), ctx.homeDir);
  if (/^file:\/\//i.test(p)) {
    p = decodeURIComponent(p.replace(/^file:\/\/(?:localhost)?/i, ""));
    if (ctx.platform === "win32") p = p.replace(/^\/(?=[A-Za-z]:)/, "");
  }
  if (ctx.platform === "win32") {
    p = p.replace(/^[\\/]{2}[?.][\\/]UNC[\\/]/i, "\\\\").replace(/^[\\/]{2}[?.][\\/](?=[A-Za-z]:)/, "");
    if (!isRemotePath(p)) p = p.replace(/^\/(?:mnt\/|cygdrive\/)?([A-Za-z])(?=\/|$)/, "$1:");
    if (/^[A-Za-z]:$/.test(p)) p += "\\";
  }
  const base = ctx.cwd ? expandHome(ctx.cwd, ctx.homeDir) : process.cwd();
  // `..` first, as Windows does; names are cleaned afterwards
  p = P.isAbsolute(p) ? P.resolve(p) : P.resolve(base, p);
  if (ctx.platform === "win32") {
    const root = P.parse(p).root;
    p = root + p.slice(root.length).split("\\").map((seg) => seg.replace(/:.*$/, "").replace(/[. ]+$/, "")).filter(Boolean).join("\\");
  }
  return p;
}

export function normalizeTargetFilePath(
  rawPath: string,
  homeDir: string,
  cwd: string | undefined,
  platform: NodeJS.Platform,
): string {
  const lexical = resolveLexically(rawPath, { homeDir, cwd, platform });
  const real = isNative(platform) && !isRemotePath(lexical) ? resolveRealPathBestEffort(lexical) : lexical;
  return normalizeForComparison(real, platform);
}

interface Protected {
  roots: Array<{ path: string; kind: ProtectedKind }>;
  files: Array<{ path: string; kind: ProtectedKind }>;
}

const cache = new Map<string, Protected>();

function protectedPaths(ctx: PathContext): Protected {
  const key = JSON.stringify([ctx.platform, ctx.homeDir, ctx.safeChainRoot, ctx.guardRootDir, ctx.nodeExecPath]);
  const known = cache.get(key);
  if (known) return known;
  const P = lib(ctx.platform);
  const both = (p: string, kind: ProtectedKind): Array<{ path: string; kind: ProtectedKind }> => {
    const names = new Set([normalizeForComparison(p, ctx.platform)]);
    if (isNative(ctx.platform)) names.add(normalizeForComparison(resolveRealPathBestEffort(p), ctx.platform));
    return [...names].map((n) => ({ path: n, kind }));
  };
  const home = (...parts: string[]): string => P.join(ctx.homeDir, ...parts);
  const result: Protected = {
    roots: [
      ...both(home(".safe-chain"), "safe-chain"),
      ...both(home(".aikido"), "safe-chain"),
      ...(ctx.safeChainRoot ? both(ctx.safeChainRoot, "safe-chain") : []),
      ...(ctx.guardRootDir ? both(ctx.guardRootDir, "guard") : []),
    ],
    files: [
      ...both(home(".gemini", "config", "hooks.json"), "hook-config"),
      ...both(home(".claude", "settings.json"), "hook-config"),
      ...both(home(".claude", "settings.local.json"), "hook-config"),
      ...both(home(".codex", "hooks.json"), "hook-config"),
      ...both(home(".codex", "config.toml"), "hook-config"),
      ...(ctx.nodeExecPath ? both(ctx.nodeExecPath, "node") : []),
    ],
  };
  cache.set(key, result);
  return result;
}

function isInside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const sep = platform === "win32" ? "\\" : "/";
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

function matchKnown(norm: string, ctx: PathContext): PathHit | null {
  const { roots, files } = protectedPaths(ctx);
  for (const r of roots) if (isInside(norm, r.path, ctx.platform)) return { kind: r.kind, relation: "inside" };
  for (const f of files) if (norm === f.path) return { kind: f.kind, relation: "inside" };
  if (PROJECT_FILES.test(norm)) return { kind: "project-config", relation: "inside" };
  for (const p of [...roots, ...files]) {
    if (isInside(p.path, norm, ctx.platform)) return { kind: p.kind, relation: "ancestor" };
  }
  return null;
}

/** A hard link has another name but the same contents. */
function matchHardLink(lexical: string, ctx: PathContext): PathHit | null {
  if (!isNative(ctx.platform)) return null;
  try {
    const target = fs.statSync(lexical);
    if (!target.isFile() || target.nlink < 2) return null;
    const { roots, files } = protectedPaths(ctx);
    const candidates = files.filter((f) => f.kind !== "node").map((f) => f.path);
    for (const r of roots.filter((x) => x.kind === "safe-chain")) {
      for (const dir of ["shims", "bin", "posix-shims"]) {
        try {
          for (const name of fs.readdirSync(path.join(r.path, dir))) candidates.push(path.join(r.path, dir, name));
        } catch {
          // No such folder
        }
      }
    }
    for (const c of candidates) {
      try {
        const st = fs.statSync(c);
        if (st.ino === target.ino && st.dev === target.dev) return { kind: "hook-config", relation: "inside" };
      } catch {
        // Not present
      }
    }
  } catch {
    // The target does not exist yet
  }
  return null;
}

function globToRegExp(segment: string): RegExp {
  let out = "";
  for (const part of segment.split(/(\*+|\?|\[[^\]]{0,200}\]|\{[^{}]{0,200}\})/)) {
    if (/^\*/.test(part)) out += "[^\\\\/]*";
    else if (part === "?") out += "[^\\\\/]";
    else if (/^\[.*\]$/.test(part)) out += "[^\\\\/]";
    else if (/^\{.*\}$/.test(part)) out += "[^\\\\/]*";
    else out += part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "i");
}

function matchGlob(raw: string, ctx: PathContext): PathHit | null {
  // Too long to match in time, and no real file needs it
  if (raw.length > 1000) return { kind: "hook-config", relation: "inside" };
  const P = lib(ctx.platform);
  let p = expandHome(raw, ctx.homeDir);
  if (ctx.platform === "win32") p = p.replace(/^\/([A-Za-z])(?=\/)/, "$1:").replace(/\//g, "\\");
  const absolute = P.isAbsolute(p) ? p : P.join(ctx.cwd ?? process.cwd(), p);
  const pattern = P.normalize(absolute).split(P.sep).filter(Boolean).map(globToRegExp);
  const { roots, files } = protectedPaths(ctx);
  const test = (target: string, isRoot: boolean): "inside" | "ancestor" | null => {
    const segs = target.split(P.sep).filter(Boolean);
    const shared = Math.min(segs.length, pattern.length);
    for (let i = 0; i < shared; i++) if (!pattern[i]!.test(segs[i]!)) return null;
    if (pattern.length === segs.length) return "inside";
    if (pattern.length > segs.length) return isRoot ? "inside" : null;
    return "ancestor";
  };
  let ancestor: PathHit | null = null;
  for (const [list, isRoot] of [[roots, true], [files, false]] as const) {
    for (const item of list) {
      const relation = test(item.path, isRoot);
      if (relation === "inside") return { kind: item.kind, relation };
      if (relation) ancestor ??= { kind: item.kind, relation };
    }
  }
  return ancestor;
}

/** Decide whether a path, as written by the agent, reaches something protected. */
export function classifyPath(raw: string, ctx: PathContext, options: { glob?: boolean } = {}): PathHit | null {
  const text = raw.trim();
  if (!text || text.includes("\0")) return null;
  if (options.glob) return matchGlob(text, ctx);

  const lexical = resolveLexically(text, ctx);
  const byName = matchKnown(normalizeForComparison(lexical, ctx.platform), ctx);
  if (byName?.relation === "inside") return byName;

  if (ctx.platform === "win32" && isRemotePath(lexical)) {
    // Never open it: Windows would authenticate to that host. Workspaces on the share are fine.
    const share = (p: string): string => p.toLowerCase().split(/[\\/]+/).slice(0, 3).join("\\");
    return ctx.cwd && share(resolveLexically(ctx.cwd, { ...ctx, cwd: undefined })) === share(lexical)
      ? byName
      : { kind: "remote", relation: "inside" };
  }
  // Length only counts once `/./` and `/../` are gone: padding must not hide a path
  if (!isNative(ctx.platform) || lexical.length > 4096) return byName;

  const byTarget = matchKnown(normalizeForComparison(resolveRealPathBestEffort(lexical), ctx.platform), ctx);
  if (byTarget?.relation === "inside") return byTarget;
  return matchHardLink(lexical, ctx) ?? byName ?? byTarget;
}

export const PROTECTED_LABEL: Record<ProtectedKind, string> = {
  "safe-chain": "protected Aikido Safe Chain path",
  "hook-config": "protected agent hook config",
  "project-config": "protected project hook or registry config",
  guard: "safe-chain-guard installation directory",
  node: "Node executable that runs safe-chain-guard",
  remote: "network or device path outside the workspace share",
};
