import fs from "node:fs";
import path from "node:path";
import { normalizeForComparison } from "../protected.ts";
import type { SafeChainInstallInfo, ShellFlavor } from "../types.ts";
import { isGitBash, shimsFor } from "./install.ts";

function isAbsoluteEntry(entry: string, platform: NodeJS.Platform): boolean {
  return platform === "win32" ? path.win32.isAbsolute(entry) : entry.startsWith("/");
}

/** Is there a program with this name in a folder? */
function hasProgram(folder: string, tool: string, extensions: string[]): boolean {
  return extensions.some((extension) => fs.existsSync(path.join(folder, `${tool}${extension}`)));
}

/**
 * For strict mode: does PATH already lead every one of these tools to its shim? Safe Chain itself
 * must be on PATH, and no folder before the shims may hold a program with the name of a tool.
 */
export function isCurrentPathProtected(
  info: SafeChainInstallInfo,
  tools: string[] = ["npm"],
  envPath: string = process.env.PATH ?? "",
  platform: NodeJS.Platform = process.platform,
  shell: ShellFlavor = platform === "win32" ? "powershell" : "bash",
): boolean {
  const shims = shimsFor(info, platform, shell);
  if (!info.hasBinary || !shims.exist || !envPath) return false;

  const entries = envPath.split(platform === "win32" ? ";" : ":").map((entry) => entry.trim());
  const indexOf = (folder: string): number => {
    const wanted = normalizeForComparison(folder, platform);
    return entries.findIndex((entry) => entry && normalizeForComparison(entry, platform) === wanted);
  };
  const shimsIndex = indexOf(shims.folder);
  if (shimsIndex === -1 || indexOf(info.binDir) === -1) return false;

  // An empty or relative entry means the current folder, which the repository controls
  const upToShims = entries.slice(0, shimsIndex + 1);
  if (!upToShims.every((entry) => isAbsoluteEntry(entry, platform))) return false;

  const foldersBefore = entries.slice(0, shimsIndex);
  const extensions =
    platform === "win32" && !isGitBash(platform, shell) ? [".cmd", ".ps1", ".exe", ".bat", ""] : ["", ".exe"];
  return tools.every(
    (tool) =>
      shims.tools.includes(tool.toLowerCase()) &&
      !foldersBefore.some((folder) => hasProgram(folder, tool, extensions)),
  );
}
