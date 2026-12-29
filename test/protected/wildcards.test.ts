import assert from "node:assert/strict";
import test from "node:test";
import { classifyPath, type PathContext } from "../../src/protected.ts";
import { OTHER_UNIX } from "../support/computers.ts";
import { expectReach, ON_UNIX, ON_WINDOWS, reach } from "../support/paths.ts";

test("wildcards match what the shell would expand", () => {
  expectReach(
    ON_UNIX,
    {
      "~/.safe-ch*": "inside safe-chain",
      "~/.safe-chai?": "inside safe-chain",
      "~/.safe-chai??": "none",
      "~/.safe-chai[mn]": "inside safe-chain",
      "~/.safe-{chain,x}": "inside safe-chain",
      "~/.safe-ch*/shims/n*": "inside safe-chain",
      "~/.codex/h*": "inside hook-config",
      "~/.codex/h*/x": "none",
      "~/.cod*": "ancestor hook-config",
      "/home/*": "ancestor safe-chain",
      "/opt/g*/x": "inside guard",
      "../opt/gu*": "inside guard",
      "src/*.ts": "none",
      "~/.safe.ch*": "none",
    },
    true,
  );
  expectReach(
    ON_WINDOWS,
    {
      "~/.safe-ch*": "inside safe-chain",
      "/c/Users/Pam/.safe-ch*": "inside safe-chain",
      "C:\\Users\\Pam\\.safe-ch*\\x": "inside safe-chain",
      "..\\npm\\gu*": "inside guard",
      "*.ts": "none",
    },
    true,
  );
  assert.equal(reach(`src/*${"a".repeat(1000)}`, ON_UNIX, true), "inside hook-config"); // too long to match in time
  assert.equal(reach(`src/*${"a".repeat(990)}`, ON_UNIX, true), "none");
});

test("a wildcard that reaches more than one thing counts as the worst of them", () => {
  const ctx: PathContext = { platform: OTHER_UNIX, homeDir: "/home/pam", cwd: "/work" };
  // The folder .safe-chain itself, and .codex, which only holds a protected file
  const hit = classifyPath("~/.*", ctx, { glob: true });
  assert.deepEqual(hit, { kind: "safe-chain", relation: "inside" });
});

test("a wildcard starts in the folder of this process when the agent does not name one", () => {
  const ctx: PathContext = { platform: process.platform, homeDir: process.cwd() };
  const hit = classifyPath(".safe-ch*", ctx, { glob: true });
  assert.deepEqual(hit, { kind: "safe-chain", relation: "inside" });
});
