import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { addGitBashShims, installSafeChain, withTempFolder } from "./folders.ts";

const CLI = fileURLToPath(new URL("../../src/cli.ts", import.meta.url));
export type Cli = (args: string[], input?: unknown) => { status: number | null; out: string; err: string };

/** A home folder with Safe Chain, and the guard's real command line that runs in it. */
export function withGuard(run: (home: string, cli: Cli) => void): void {
  withTempFolder((home) => {
    installSafeChain(home, process.platform, ["npm", "npx"]);
    addGitBashShims(home);
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.SAFE_CHAIN_GUARD_MODE;
    delete env.SAFE_CHAIN_GUARD_SHELL;
    run(home, (args, input = "") => {
      const text = typeof input === "string" ? input : JSON.stringify(input);
      const options = {
        env,
        cwd: home,
        input: text,
        encoding: "utf8",
        timeout: 60_000,
        windowsHide: true,
      } as const;
      const { status, stdout, stderr } = spawnSync(process.execPath, [CLI, ...args], options);
      return { status, out: stdout, err: stderr };
    });
  });
}
