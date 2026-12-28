import { isHardLinkToProtected } from "./protected/hard-links.ts";
import { followLinks, resolveRealPathBestEffort } from "./protected/links.ts";
import { matchLocation, type PathHit } from "./protected/locations.ts";
import type { ProtectedKind } from "./protected/names.ts";
import {
  isNative,
  isRemotePath,
  normalizeForComparison,
  type PathContext,
  resolveLexically,
  toAbsolute,
} from "./protected/paths.ts";
import { matchWildcardPath } from "./protected/wildcards.ts";

export { normalizeTargetFilePath, resolveRealPathBestEffort } from "./protected/links.ts";
/**
 * Does a path, however it is written, reach something that agents may not change?
 *
 * - `protected/names.ts`: the list of what is protected. A new file is one line there.
 * - `protected/locations.ts`: where those files are for this user.
 * - `protected/paths.ts`: brings a path to one form (home folder, drives, `..`).
 * - `protected/links.ts`: finds the file behind symlinks.
 * - `protected/wildcards.ts` and `protected/hard-links.ts`: two ways to reach a file by another name.
 */
export type { PathHit } from "./protected/locations.ts";
export { HOOK_FILES, PROTECTED_FRAGMENT, type ProtectedKind } from "./protected/names.ts";
export { defaultPathContext, normalizeForComparison, type PathContext } from "./protected/paths.ts";

/** Longest path that is looked up on disk. */
const MAX_PATH_LENGTH = 4096;

/** `\\host\share` of a network path. */
function shareOf(p: string): string {
  return p
    .toLowerCase()
    .split(/[\\/]+/)
    .slice(0, 3)
    .join("\\");
}

/** A path on the network is allowed only when the agent works on the same share. */
function classifyRemotePath(target: string, ctx: PathContext): PathHit | null {
  const workspace = ctx.cwd ? resolveLexically(ctx.cwd, { ...ctx, cwd: undefined }) : null;
  if (workspace !== null) {
    // The workspace can also be a connected drive, or a link to the share
    const real = isNative(ctx.platform) ? resolveRealPathBestEffort(workspace) : workspace;
    if ([workspace, real].some((folder) => shareOf(folder) === shareOf(target))) return null;
  }
  return { kind: "remote", relation: "inside" };
}

/** Decide whether a path, as written by the agent, reaches something protected. */
export function classifyPath(
  raw: string,
  ctx: PathContext,
  options: { glob?: boolean } = {},
): PathHit | null {
  const text = raw.trim();
  if (!text || text.includes("\0")) return null;
  if (options.glob) return matchWildcardPath(text, ctx);

  const target = resolveLexically(text, ctx);
  const byName = matchLocation(normalizeForComparison(target, ctx.platform), ctx);
  if (byName?.relation === "inside") return byName;
  if (isRemotePath(target, ctx.platform)) return classifyRemotePath(target, ctx) ?? byName;
  // Length only counts once `/./` and `/../` are gone: padding must not hide a path
  if (!isNative(ctx.platform) || target.length > MAX_PATH_LENGTH) return byName;

  const onDisk = [target, ...withDotsAfterLinks(text, ctx)].map((p) => classifyOnDisk(p, ctx));
  const hits = [byName, ...onDisk].filter((hit) => hit !== null);
  return hits.find((hit) => hit.relation === "inside") ?? hits[0] ?? null;
}

/**
 * On Unix `link/..` is the folder above the target of the link. Programs that remove both names
 * before they open the file get another one, so both readings count.
 */
function withDotsAfterLinks(text: string, ctx: PathContext): string[] {
  const written = toAbsolute(text, ctx);
  const isAmbiguous = ctx.platform !== "win32" && written.includes("/..");
  return isAmbiguous && written.length <= MAX_PATH_LENGTH ? [written] : [];
}

/** The same question for the file behind the links. */
function classifyOnDisk(target: string, ctx: PathContext): PathHit | null {
  const linked = followLinks(target);
  if (isRemotePath(linked, ctx.platform)) return classifyRemotePath(linked, ctx);
  const real = resolveRealPathBestEffort(linked);
  const hit = matchLocation(normalizeForComparison(real, ctx.platform), ctx);
  if (hit?.relation === "inside") return hit;
  return isHardLinkToProtected(real, ctx) ? { kind: "hook-config", relation: "inside" } : hit;
}

/** How each kind is called in messages to the user. */
export const PROTECTED_LABEL: Record<ProtectedKind, string> = {
  "safe-chain": "protected Aikido Safe Chain path",
  "hook-config": "protected agent hook config",
  "project-config": "protected project hook or registry config",
  guard: "safe-chain-guard installation directory",
  node: "Node executable that runs safe-chain-guard",
  remote: "network or device path outside the workspace share",
};
