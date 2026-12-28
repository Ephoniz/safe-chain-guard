import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectSafeChainInstall, ensurePosixShims } from "../../src/policy.ts";

/** Everything a test needs on disk is made in a new folder, which is gone afterwards. */
export function withTempFolder(run: (folder: string) => void): void {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scg-test-")));
  try {
    run(folder);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
}

/** Writes a file, and makes the folders above it. */
export function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** Puts the files of Safe Chain in a home folder: the program, and a shim for each tool. */
export function installSafeChain(home: string, platform: NodeJS.Platform, tools = ["npm", "pip"]): void {
  const windows = platform === "win32";
  const root = path.join(home, ".safe-chain");
  writeFile(path.join(root, "bin", windows ? "safe-chain.exe" : "safe-chain"), "");
  for (const tool of tools) {
    writeFile(path.join(root, "shims", windows ? `${tool}.cmd` : tool), `exec safe-chain ${tool}`);
  }
}

/** Adds what `safe-chain-guard install` makes on Windows: shims that Git Bash can run. */
export function addGitBashShims(home: string): void {
  if (process.platform === "win32") ensurePosixShims(detectSafeChainInstall(home, "win32"));
}

/** Change environment variables for one test. `undefined` removes the variable. */
export function withEnv(values: Record<string, string | undefined>, run: () => void): void {
  const before = Object.keys(values).map((name) => [name, process.env[name]] as const);
  const set = (name: string, value: string | undefined): void => {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  };
  try {
    for (const [name, value] of Object.entries(values)) set(name, value);
    run();
  } finally {
    for (const [name, value] of before) set(name, value);
  }
}
