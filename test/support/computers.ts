import path from "node:path";
import type { PolicyOptions, SafeChainInstallInfo } from "../../src/types.ts";
import { words } from "./lists.ts";

/**
 * Pam's two computers. Both have this guard, and Safe Chain with a shim for every tool. They exist only
 * in the tests, not on disk, so every machine that runs the tests gives the same answers.
 *
 * A test that needs something else says so: `{ ...LINUX, cwd: "/home/pam/.codex" }`.
 */

const TOOLS = words(`bun bunx npm npx pdm pip pip3 pipx pnpm pnpx poetry python python3 uv uvx yarn`);

/** Safe Chain after its setup, in this folder. */
export function safeChainIn(folder: string): SafeChainInstallInfo {
  const { join } = folder.includes("\\") ? path.win32 : path.posix;
  return {
    hasBinary: true,
    hasShims: true,
    hasPosixShims: true,
    availableShims: TOOLS,
    binDir: join(folder, "bin"),
    shimsDir: join(folder, "shims"),
    posixShimsDir: join(folder, "posix-shims"),
  };
}

export const LINUX = {
  platform: "linux",
  shell: "bash",
  homeDir: "/home/pam",
  cwd: "/work",
  guardRootDir: "/opt/guard",
  nodeExecPath: "/opt/node/bin/node",
  safeChainInfo: safeChainIn("/home/pam/.safe-chain"),
} satisfies PolicyOptions;

export const WINDOWS = {
  platform: "win32",
  shell: "powershell",
  homeDir: "C:\\Users\\Pam",
  cwd: "D:\\work",
  guardRootDir: "D:\\npm\\guard",
  nodeExecPath: "C:\\node\\node.exe",
  safeChainInfo: safeChainIn("C:\\Users\\Pam\\.safe-chain"),
} satisfies PolicyOptions;

/** A Unix that is not this machine. The guard then never looks a path up on disk. */
export const OTHER_UNIX: NodeJS.Platform = process.platform === "darwin" ? "linux" : "darwin";
