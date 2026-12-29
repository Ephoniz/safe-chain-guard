import assert from "node:assert/strict";
import { classifyPath, type PathContext } from "../../src/protected.ts";
import { OTHER_UNIX } from "./computers.ts";

/**
 * What a path reaches, as the guard sees it. The folders avoid names that a second rule also protects, so
 * that one rule cannot cover for another.
 */

export const ON_WINDOWS: PathContext = {
  platform: "win32",
  homeDir: "C:\\Users\\Pam",
  cwd: "D:\\work",
  guardRootDir: "D:\\npm\\guard",
  nodeExecPath: "C:\\node\\node.exe",
  safeChainRoot: "E:\\sc",
};

export const ON_UNIX: PathContext = {
  platform: OTHER_UNIX,
  homeDir: "/home/pam",
  cwd: "/work",
  guardRootDir: "/opt/guard",
  nodeExecPath: "/opt/node/bin/node",
  safeChainRoot: "/opt/sc",
};

/** `inside guard` is a file of the guard, `ancestor guard` a folder above it. */
export const reach = (raw: string, ctx: PathContext, glob = false): string => {
  const hit = classifyPath(raw, ctx, { glob });
  return hit ? `${hit.relation} ${hit.kind}` : "none";
};

/** Every path of the table reaches what stands next to it. */
export const expectReach = (ctx: PathContext, rows: Record<string, string>, glob = false): void => {
  assert.deepEqual(Object.fromEntries(Object.keys(rows).map((p) => [p, reach(p, ctx, glob)])), rows);
};
