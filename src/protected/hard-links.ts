import fs from "node:fs";
import { protectedLocations } from "./locations.ts";
import { type PathContext, pathRules } from "./paths.ts";

/** A hard link gives a protected file a second name, and nothing in that name shows it. */

function statOrNull(p: string): fs.Stats | null {
  try {
    return fs.statSync(p);
  } catch {
    return null;
  }
}

function filesIn(folder: string): string[] {
  const { join } = pathRules(process.platform);
  try {
    return fs.readdirSync(folder).map((name) => join(folder, name));
  } catch {
    return [];
  }
}

/** Is this file on disk, under another name, a hook config or a file of Safe Chain? */
export function isHardLinkToProtected(target: string, ctx: PathContext): boolean {
  const stats = statOrNull(target);
  if (!stats?.isFile() || stats.nlink < 2) return false;

  const { roots, files } = protectedLocations(ctx);
  const configs = files.filter((file) => file.kind === "hook-config").map((file) => file.path);
  const programs = roots
    .filter((root) => root.kind === "safe-chain")
    .flatMap((root) =>
      ["shims", "bin", "posix-shims"].map((name) => pathRules(ctx.platform).join(root.path, name)),
    )
    .flatMap(filesIn);
  return [...configs, ...programs].some((candidate) => {
    const other = statOrNull(candidate);
    return other?.ino === stats.ino && other.dev === stats.dev;
  });
}
