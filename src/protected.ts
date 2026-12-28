import { isHardLinkToProtected } from "./protected/hard-links.ts";
import { matchLocation, type PathHit, type ProtectedKind } from "./protected/locations.ts";
import {
  isNative,
  isRemotePath,
  normalizeForComparison,
  type PathContext,
  resolveLexically,
  resolveRealPathBestEffort,
} from "./protected/paths.ts";
import { matchWildcardPath } from "./protected/wildcards.ts";

/**
 * Does a path, however it is written, reach something that agents may not change?
 *
 * - `protected/locations.ts`: the list of what is protected.
 * - `protected/paths.ts`: brings a path to one form (home folder, drives, `..`, symlinks).
 * - `protected/wildcards.ts` and `protected/hard-links.ts`: two ways to reach a file by another name.
 */
export { type PathHit, PROTECTED_FRAGMENT, type ProtectedKind } from "./protected/locations.ts";
export {
  defaultPathContext,
  normalizeForComparison,
  normalizeTargetFilePath,
  type PathContext,
  resolveRealPathBestEffort,
} from "./protected/paths.ts";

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

function isOnWorkspaceShare(target: string, ctx: PathContext): boolean {
  if (!ctx.cwd) return false;
  return shareOf(resolveLexically(ctx.cwd, { ...ctx, cwd: undefined })) === shareOf(target);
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

  // Nothing below this line may see a network path: Windows would authenticate to that host
  if (ctx.platform === "win32" && isRemotePath(target)) {
    return isOnWorkspaceShare(target, ctx) ? byName : { kind: "remote", relation: "inside" };
  }
  // Length only counts once `/./` and `/../` are gone: padding must not hide a path
  if (!isNative(ctx.platform) || target.length > MAX_PATH_LENGTH) return byName;

  const realPath = resolveRealPathBestEffort(target);
  const byTarget = matchLocation(normalizeForComparison(realPath, ctx.platform), ctx);
  if (byTarget?.relation === "inside") return byTarget;
  if (isHardLinkToProtected(target, ctx)) return { kind: "hook-config", relation: "inside" };
  return byName ?? byTarget;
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
