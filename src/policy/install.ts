import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SafeChainInstallInfo, ShellFlavor } from "../types.ts";

/** Finds Safe Chain on disk: `~/.safe-chain/bin`, `shims` and `posix-shims`. */

function namesIn(folder: string): string[] {
  try {
    return fs.readdirSync(folder);
  } catch {
    return [];
  }
}

export function detectSafeChainInstall(
  homeDir: string = os.homedir(),
  platform: NodeJS.Platform = process.platform,
): SafeChainInstallInfo {
  const rootDir = path.join(homeDir, ".safe-chain");
  const binDir = path.join(rootDir, "bin");
  const shimsDir = path.join(rootDir, "shims");
  const posixShimsDir = path.join(rootDir, "posix-shims");

  const programs = platform === "win32" ? ["safe-chain.exe", "safe-chain.cmd", "safe-chain"] : ["safe-chain"];
  const binaryPath = programs.map((name) => path.join(binDir, name)).find((file) => fs.existsSync(file));

  // On Windows one tool has several files: `npm.cmd`, `npm.ps1`
  const shims = namesIn(shimsDir).map((file) => file.toLowerCase().replace(/\.(?:cmd|ps1|exe|bat|sh)$/, ""));
  const availableShims = [...new Set(shims.filter(Boolean))].sort();
  const posixShims = namesIn(posixShimsDir).map((file) => file.toLowerCase());

  return {
    hasBinary: Boolean(binaryPath),
    hasShims: availableShims.length > 0,
    binDir,
    shimsDir,
    posixShimsDir,
    hasPosixShims: posixShims.length > 0,
    posixShims,
    binaryPath,
    availableShims,
  };
}

/** The folder that holds `bin` and the shims. */
export function safeChainRootOf(info: SafeChainInstallInfo, platform: NodeJS.Platform): string | undefined {
  const rules = platform === "win32" ? path.win32 : path.posix;
  return rules.isAbsolute(info.binDir) ? rules.dirname(info.binDir) : undefined;
}

/** Tool names that need no quotes in a shell. */
export const PLAIN_TOOL_NAME = /^[a-z0-9._-]+$/i;

/** Git Bash ignores the `.cmd` shims, so on Windows it has a folder of its own. */
export function isGitBash(platform: NodeJS.Platform, shell: ShellFlavor): boolean {
  return platform === "win32" && shell === "bash";
}

/** The folder with the shims that a shell uses, and the names of the tools in it. */
export function shimsFor(
  info: SafeChainInstallInfo,
  platform: NodeJS.Platform,
  shell: ShellFlavor,
): { folder: string; exist: boolean; tools: string[] } {
  return isGitBash(platform, shell)
    ? {
        folder: info.posixShimsDir,
        exist: info.hasPosixShims,
        tools: info.posixShims ?? info.availableShims,
      }
    : { folder: info.shimsDir, exist: info.hasShims, tools: info.availableShims };
}
