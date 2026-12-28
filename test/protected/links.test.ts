import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { evaluateFileWrite, normalizeTargetFilePath } from "../../src/policy.ts";
import { type PathContext, resolveRealPathBestEffort } from "../../src/protected.ts";
import { decide } from "../support/decisions.ts";
import { withTempFolder } from "../support/folders.ts";
import { reach } from "../support/paths.ts";

/** The file behind a link counts, on a real disk. Links to other computers are in network-links.test.ts. */

test("symlinks and hard links are followed to the real file", { skip: process.platform === "win32" }, () => {
  withTempFolder((dir) => {
    const home = path.join(dir, "home");
    const work = path.join(dir, "work");
    for (const d of ["shims", "bin", "posix-shims"])
      fs.mkdirSync(path.join(home, ".safe-chain", d), { recursive: true });
    fs.mkdirSync(work);
    const ctx: PathContext = { platform: process.platform, homeDir: home, cwd: work };
    for (const d of ["shims", "bin", "posix-shims"]) {
      fs.writeFileSync(path.join(home, ".safe-chain", d, "npm"), "x");
      fs.linkSync(path.join(home, ".safe-chain", d, "npm"), path.join(work, `hard-${d}`));
      assert.equal(reach(`hard-${d}`, ctx), "inside hook-config", d);
    }
    fs.writeFileSync(path.join(work, "one"), "x");
    fs.linkSync(path.join(work, "one"), path.join(work, "two"));
    assert.equal(reach("two", ctx), "none");

    fs.symlinkSync(path.join(home, ".safe-chain"), path.join(work, "folder"));
    fs.symlinkSync("folder", path.join(work, "chain"));
    fs.symlinkSync("chain/shims/not-yet", path.join(work, "dangling"));
    for (const p of ["folder/shims/npm", "chain/new/file", "dangling"])
      assert.equal(reach(p, ctx), "inside safe-chain", p);

    fs.symlinkSync("loop-b", path.join(work, "loop-a"));
    fs.symlinkSync("loop-a", path.join(work, "loop-b"));
    assert.equal(typeof resolveRealPathBestEffort(path.join(work, "loop-a")), "string");
    assert.equal(resolveRealPathBestEffort(path.join(work, "a", "b")), path.join(work, "a", "b"));

    // The protected folder itself can be a link
    const moved = path.join(dir, "elsewhere");
    fs.renameSync(path.join(home, ".safe-chain"), moved);
    fs.symlinkSync(moved, path.join(home, ".safe-chain"));
    assert.equal(
      reach(path.join(moved, "shims", "npm"), { ...ctx, guardRootDir: "/fresh-cache-key" }),
      "inside safe-chain",
    );
  });
});

test("an edit through a symlink or a hard link is denied", {
  skip: process.platform === "win32",
}, () => {
  withTempFolder((root) => {
    const home = path.join(root, "home");
    const repo = path.join(root, "repo");
    fs.mkdirSync(path.join(home, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(repo, "cfg"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".claude"));
    fs.writeFileSync(path.join(home, ".codex", "hooks.json"), "{}");
    fs.writeFileSync(path.join(repo, "cfg", "npm.txt"), "");
    fs.symlinkSync("cfg/npm.txt", path.join(repo, ".npmrc"));
    fs.symlinkSync(".claude/settings.local.json", path.join(repo, "notes.json")); // target does not exist
    fs.linkSync(path.join(home, ".codex", "hooks.json"), path.join(repo, "hard.json"));
    const write = (p: string): string => evaluateFileWrite([p], { homeDir: home, cwd: repo }).action;
    assert.equal(write(".npmrc"), "deny");
    assert.equal(write("notes.json"), "deny");
    assert.equal(write("hard.json"), "deny");
    assert.equal(write("cfg/other.txt"), "allow");
  });
});

test("the path of a file is the one behind its links", { skip: process.platform === "win32" }, () => {
  withTempFolder((dir) => {
    fs.mkdirSync(path.join(dir, "real"));
    fs.symlinkSync("real", path.join(dir, "link"));
    const read = (platform: NodeJS.Platform): string =>
      path.basename(path.dirname(normalizeTargetFilePath("link/new.txt", "/home/pam", dir, platform)));
    assert.equal(read(process.platform), "real");
    // Paths of another platform are only text
    assert.equal(read(process.platform === "darwin" ? "linux" : "darwin"), "link");
  });
});

test("two dots after a link lead to the folder above its target", {
  skip: process.platform === "win32",
}, () => {
  withTempFolder((dir) => {
    for (const folder of ["home/.codex/sessions", "home/.safe-chain/shims", "work/src/deep"])
      fs.mkdirSync(path.join(dir, folder), { recursive: true });
    fs.symlinkSync("../home/.codex/sessions", path.join(dir, "work", "logs"));
    fs.symlinkSync("src/deep", path.join(dir, "work", "deep"));
    const options = { shell: "bash", homeDir: path.join(dir, "home"), cwd: path.join(dir, "work") } as const;
    for (const command of [
      "echo x > logs/../hooks.json",
      "echo x > logs/../../.codex/hooks.json",
      "rm logs/../../.safe-chain/shims/npm",
      "rm ./src/../logs/../hooks.json",
    ])
      assert.equal(decide(command, options), "deny", command);
    for (const command of ["echo x > logs/today.txt", "echo x > deep/../a.ts", "rm src/../a.ts", "rm ../x"])
      assert.equal(decide(command, options), "allow", command);
  });
});
