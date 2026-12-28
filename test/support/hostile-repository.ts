import fs from "node:fs";
import path from "node:path";
import { withEnv, withTempFolder } from "./folders.ts";

/** Work inside a repository that brings its own copy of every program that doctor needs. */
export function insideHostileRepository(run: (home: string) => void): void {
  const script = "#!/bin/sh\necho DECOY\n";
  withTempFolder((home) => {
    withTempFolder((repo) => {
      fs.mkdirSync(path.join(repo, "tools"));
      for (const name of ["safe-chain", "npm", "sh", "bash", "cmd", "powershell"]) {
        for (const file of [name, `${name}.exe`, `${name}.cmd`, path.join("tools", `${name}.exe`)]) {
          fs.writeFileSync(path.join(repo, file), script, { mode: 0o755 });
        }
      }
      fs.writeFileSync(path.join(repo, "decoy"), script, { mode: 0o755 });
      fs.writeFileSync(path.join(repo, "decoy.cmd"), "@echo DECOY\r\n");
      const env = {
        HOME: home,
        USERPROFILE: home,
        PATH: `.${path.delimiter}${process.env.PATH}`,
        // Some agents set it for the programs they start, these tests included: doctor must not count on that
        NoDefaultCurrentDirectoryInExePath: undefined,
      };
      const cwd = process.cwd();
      process.chdir(repo);
      try {
        withEnv(env, () => run(home));
      } finally {
        process.chdir(cwd);
      }
    });
  });
}
