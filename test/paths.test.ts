import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  buildSafeChainPrefix,
  detectSafeChainInstall,
  ensurePosixShims,
  evaluateCommand,
  isCurrentPathProtected,
  stripExactSafeChainPrefix,
} from "../src/policy.ts";
import {
  classifyPath,
  normalizeForComparison,
  type PathContext,
  resolveRealPathBestEffort,
} from "../src/protected.ts";
import type { SafeChainInstallInfo } from "../src/types.ts";

/** Direct tests of each path rule. Paths avoid names that a second rule also protects. */

const WIN: PathContext = {
  platform: "win32",
  homeDir: "C:\\Users\\Pam",
  cwd: "D:\\work",
  guardRootDir: "D:\\npm\\guard",
  nodeExecPath: "C:\\node\\node.exe",
  safeChainRoot: "E:\\sc",
};
// Never the platform of this machine, so nothing is looked up on disk
const UNIX: PathContext = {
  platform: process.platform === "darwin" ? "linux" : "darwin",
  homeDir: "/home/pam",
  cwd: "/work",
  guardRootDir: "/opt/guard",
  nodeExecPath: "/opt/node/bin/node",
  safeChainRoot: "/opt/sc",
};
const show = (raw: string, ctx: PathContext, glob = false): string => {
  const hit = classifyPath(raw, ctx, { glob });
  return hit ? `${hit.relation} ${hit.kind}` : "none";
};
const table = (ctx: PathContext, rows: Record<string, string>, glob = false): void => {
  assert.deepEqual(Object.fromEntries(Object.keys(rows).map((p) => [p, show(p, ctx, glob)])), rows);
};

function withTemp(run: (dir: string) => void): void {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scg-paths-")));
  try {
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("Windows spellings of the same path", () => {
  table(WIN, {
    "C:\\Users\\Pam\\.safe-chain\\shims\\npm.cmd": "inside safe-chain",
    "c:/users/PAM/.SAFE-CHAIN/x": "inside safe-chain",
    "~/.safe-chain/x": "inside safe-chain",
    "~\\.safe-chain": "inside safe-chain",
    "$HOME/.safe-chain/x": "inside safe-chain",
    "${HOME}/.safe-chain/x": "inside safe-chain",
    "$env:USERPROFILE\\.safe-chain\\x": "inside safe-chain",
    "${env:USERPROFILE}\\.safe-chain\\x": "inside safe-chain",
    "%USERPROFILE%\\.safe-chain\\x": "inside safe-chain",
    "/c/Users/Pam/.safe-chain/x": "inside safe-chain",
    "/mnt/c/Users/Pam/.safe-chain/x": "inside safe-chain",
    "/cygdrive/c/Users/Pam/.safe-chain/x": "inside safe-chain",
    "file:///C:/Users/Pam/.safe-chain/x": "inside safe-chain",
    "file://localhost/C:/Users/Pam/.safe%2Dchain/x": "inside safe-chain",
    "\\\\?\\C:\\Users\\Pam\\.safe-chain\\x": "inside safe-chain",
    "\\\\.\\C:\\Users\\Pam\\.safe-chain\\x": "inside safe-chain",
    "C:\\Users\\Pam\\.safe-chain.\\x": "inside safe-chain",
    "C:\\Users\\Pam\\.safe-chain \\x": "inside safe-chain",
    "C:\\Users\\Pam\\.safe-chain::$INDEX_ALLOCATION\\x": "inside safe-chain",
    "C:\\Users\\Pam\\docs\\..\\.safe-chain\\x": "inside safe-chain",
    "~/.aikido/config.json": "inside safe-chain",
    "E:\\sc\\bin\\x": "inside safe-chain",
    "D:\\npm\\guard\\dist\\cli.js": "inside guard",
    "..\\npm\\guard\\x": "inside guard",
    "C:\\node\\node.exe": "inside node",
    "/c": "ancestor safe-chain",
    "C:": "ancestor safe-chain",
    "C:\\Users": "ancestor safe-chain",
    "D:\\npm": "ancestor guard",
    "C:\\node": "ancestor node",
    "C:\\Users\\Pam\\.safe-chainx\\y": "none",
    "D:\\work\\a.ts": "none",
    "a.ts": "none",
    "": "none",
    "  ": "none",
    "\\\\host\\share\\x": "inside remote",
    "\\\\?\\UNC\\host\\share\\x": "inside remote",
    "//host/share/x": "inside remote",
  });
  // A workspace on a share may use that share, and no other
  const onShare = { ...WIN, cwd: "\\\\host\\share\\app" };
  table(onShare, {
    "\\\\HOST\\share\\y": "none",
    "b.ts": "none",
    "\\\\host\\other\\y": "inside remote",
    "\\\\evil\\share\\y": "inside remote",
  });
  assert.equal(show("\\\\host\\share\\.npmrc", onShare), "inside project-config");
});

test("Unix paths and folders above the protected ones", () => {
  table(UNIX, {
    "/home/pam/.safe-chain": "inside safe-chain",
    "~/.safe-chain/shims/npm": "inside safe-chain",
    "~": "ancestor safe-chain",
    "/": "ancestor safe-chain",
    "/opt/sc/x": "inside safe-chain",
    "/opt/guard/x": "inside guard",
    "/opt/node/bin/node": "inside node",
    "/opt/node/bin": "ancestor node",
    "~/.gemini/config/hooks.json": "inside hook-config",
    "~/.gemini/config": "ancestor hook-config",
    "~/.claude/settings.json": "inside hook-config",
    "~/.claude/settings.local.json": "inside hook-config",
    "~/.codex/hooks.json": "inside hook-config",
    "~/.codex/config.toml": "inside hook-config",
    "/work/.claude/settings.json": "inside project-config",
    ".agents/hooks.json": "inside project-config",
    "file:///home/pam/.safe-chain/x": "inside safe-chain",
    "~/.safe-chain-notes": "none",
    "~pam/x": "none",
    "/c/Users/Pam/.safe-chain/x": "none", // drive letters mean nothing here
    "src/a.ts": "none",
  });
  const elsewhere = { ...UNIX, cwd: "~/.safe-chain" };
  assert.equal(show("shims/npm", elsewhere), "inside safe-chain");
  const minimal: PathContext = { platform: UNIX.platform, homeDir: "/home/pam", cwd: "/work" };
  table(minimal, {
    "/opt/guard/x": "none",
    "/opt/sc/x": "none",
    "/opt/node/bin/node": "none",
    "~/.safe-chain/x": "inside safe-chain",
  });
});

test("padding cannot make a path too long to check", () => {
  for (const ctx of [UNIX, WIN, { ...UNIX, platform: process.platform, homeDir: os.homedir() }]) {
    assert.equal(show(`~/.safe-chain/${"./".repeat(5000)}shims/npm`, ctx), "inside safe-chain");
    assert.equal(show(`~/${"a/../".repeat(5000)}.safe-chain/x`, ctx), "inside safe-chain");
    assert.equal(show(`src/${"a".repeat(9000)}`, ctx), "none");
  }
});

test("wildcards match what the shell would expand", () => {
  table(
    UNIX,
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
  table(
    WIN,
    {
      "~/.safe-ch*": "inside safe-chain",
      "/c/Users/Pam/.safe-ch*": "inside safe-chain",
      "C:\\Users\\Pam\\.safe-ch*\\x": "inside safe-chain",
      "..\\npm\\gu*": "inside guard",
      "*.ts": "none",
    },
    true,
  );
  assert.equal(show(`src/*${"a".repeat(1000)}`, UNIX, true), "inside hook-config"); // too long to match in time
  assert.equal(show(`src/*${"a".repeat(990)}`, UNIX, true), "none");
});

test("names are compared the way each file system does", () => {
  assert.equal(normalizeForComparison("C:\\A\\b\\", "win32"), "c:\\a\\b");
  assert.equal(normalizeForComparison("C:\\", "win32"), "c:");
  assert.equal(normalizeForComparison("/A/b/", "linux"), "/A/b");
  assert.equal(normalizeForComparison("/", "linux"), "/");
  assert.equal(normalizeForComparison("/A/\u017F", "darwin"), "/a/s");
});

test("links: the real file decides", { skip: process.platform === "win32" }, () => {
  withTemp((dir) => {
    const home = path.join(dir, "home");
    const work = path.join(dir, "work");
    for (const d of ["shims", "bin", "posix-shims"])
      fs.mkdirSync(path.join(home, ".safe-chain", d), { recursive: true });
    fs.mkdirSync(work);
    const ctx: PathContext = { platform: process.platform, homeDir: home, cwd: work };
    for (const d of ["shims", "bin", "posix-shims"]) {
      fs.writeFileSync(path.join(home, ".safe-chain", d, "npm"), "x");
      fs.linkSync(path.join(home, ".safe-chain", d, "npm"), path.join(work, `hard-${d}`));
      assert.equal(show(`hard-${d}`, ctx), "inside hook-config", d);
    }
    fs.writeFileSync(path.join(work, "one"), "x");
    fs.linkSync(path.join(work, "one"), path.join(work, "two"));
    assert.equal(show("two", ctx), "none");

    fs.symlinkSync(path.join(home, ".safe-chain"), path.join(work, "folder"));
    fs.symlinkSync("folder", path.join(work, "chain"));
    fs.symlinkSync("chain/shims/not-yet", path.join(work, "dangling"));
    for (const p of ["folder/shims/npm", "chain/new/file", "dangling"])
      assert.equal(show(p, ctx), "inside safe-chain", p);

    fs.symlinkSync("loop-b", path.join(work, "loop-a"));
    fs.symlinkSync("loop-a", path.join(work, "loop-b"));
    assert.equal(typeof resolveRealPathBestEffort(path.join(work, "loop-a")), "string");
    assert.equal(resolveRealPathBestEffort(path.join(work, "a", "b")), path.join(work, "a", "b"));

    // The protected folder itself can be a link
    const moved = path.join(dir, "elsewhere");
    fs.renameSync(path.join(home, ".safe-chain"), moved);
    fs.symlinkSync(moved, path.join(home, ".safe-chain"));
    assert.equal(
      show(path.join(moved, "shims", "npm"), { ...ctx, guardRootDir: "/fresh-cache-key" }),
      "inside safe-chain",
    );
  });
});

test("Safe Chain is detected from what is on disk", () => {
  withTemp((home) => {
    const root = path.join(home, ".safe-chain");
    const empty = detectSafeChainInstall(home, "linux");
    assert.deepEqual(
      [empty.hasBinary, empty.hasShims, empty.hasPosixShims, empty.availableShims],
      [false, false, false, []],
    );
    assert.equal(ensurePosixShims(empty), false);
    assert.equal(fs.existsSync(root), false);

    for (const d of ["bin", "shims"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", "safe-chain.exe"), "");
    assert.equal(detectSafeChainInstall(home, "linux").hasBinary, false);
    assert.equal(detectSafeChainInstall(home, "win32").hasBinary, true);
    assert.equal(ensurePosixShims(detectSafeChainInstall(home, "win32")), false); // no shims yet

    for (const f of ["npm.cmd", "NPX.ps1", "pip", "weird name.cmd", ".cmd"])
      fs.writeFileSync(path.join(root, "shims", f), "");
    const info = detectSafeChainInstall(home, "win32");
    assert.deepEqual(info.availableShims, ["npm", "npx", "pip", "weird name"]);
    assert.equal(info.hasPosixShims, false);

    assert.equal(ensurePosixShims(info), true);
    const posix = path.join(root, "posix-shims");
    assert.deepEqual(fs.readdirSync(posix).sort(), ["npm", "npx", "pip"]); // nothing that needs quoting
    const script = fs.readFileSync(path.join(posix, "npm"), "utf8");
    assert.match(script, /^#!\/usr\/bin\/env sh\n[\s\S]*unset PKG_EXECPATH\nexec safe-chain npm "\$@"\n$/);
    assert.deepEqual([...(detectSafeChainInstall(home, "win32").posixShims ?? [])].sort(), [
      "npm",
      "npx",
      "pip",
    ]);

    // A changed shim is repaired, a good one is left alone
    fs.writeFileSync(path.join(posix, "npm"), "tampered");
    const old = new Date(2020, 1, 1);
    fs.utimesSync(path.join(posix, "pip"), old, old);
    assert.equal(ensurePosixShims(info), true);
    assert.equal(fs.readFileSync(path.join(posix, "npm"), "utf8"), script);
    assert.equal(fs.statSync(path.join(posix, "pip")).mtime.getFullYear(), 2020);

    fs.rmSync(posix, { recursive: true });
    fs.writeFileSync(posix, "a file is in the way");
    assert.equal(ensurePosixShims(info), false);
    assert.equal(detectSafeChainInstall(home, "win32").hasPosixShims, false);
  });
});

test("Git Bash on Windows: missing shims are made on the first install", () => {
  withTemp((home) => {
    const root = path.join(home, ".safe-chain");
    for (const d of ["bin", "shims"]) fs.mkdirSync(path.join(root, d), { recursive: true });
    fs.writeFileSync(path.join(root, "bin", "safe-chain.exe"), "");
    fs.writeFileSync(path.join(root, "shims", "npm.cmd"), "");
    const run = (shell?: "bash"): ReturnType<typeof evaluateCommand> =>
      evaluateCommand("npm install x", { platform: "win32", homeDir: home, ...(shell && { shell }) });
    assert.match(run().rewrittenCommand!, /^Remove-Item Function:/); // PowerShell unless told otherwise
    assert.equal(fs.existsSync(path.join(root, "posix-shims")), false);
    assert.match(run("bash").rewrittenCommand!, /posix-shims/);
    assert.equal(fs.existsSync(path.join(root, "posix-shims", "npm")), true);

    fs.rmSync(path.join(root, "posix-shims"), { recursive: true });
    fs.writeFileSync(path.join(root, "posix-shims"), "in the way");
    assert.match(run("bash").reason!, /POSIX shims not found/);
  });
});

const WIN_INFO: SafeChainInstallInfo = {
  hasBinary: true,
  hasShims: true,
  hasPosixShims: true,
  availableShims: ["npm", "npx"],
  posixShims: ["npm"],
  binDir: "C:\\sc\\bin",
  shimsDir: "C:\\sc\\shims",
  posixShimsDir: "C:\\sc\\posix-shims",
};

test("strict mode: PATH counts only when the right shims come first", () => {
  const check = (
    envPath: string,
    tools = ["npm"],
    shell: "bash" | "powershell" = "powershell",
    info = WIN_INFO,
  ): boolean => isCurrentPathProtected(info, tools, envPath, "win32", shell);
  assert.equal(check("C:\\sc\\shims;C:\\sc\\bin;C:\\x"), true);
  assert.equal(check("C:\\SC\\Shims\\;C:\\sc\\bin"), true);
  assert.equal(check("C:\\sc\\bin;C:\\sc\\shims"), true);
  assert.equal(check("C:\\sc\\shims"), false);
  assert.equal(check("C:\\sc\\bin"), false);
  assert.equal(check(""), false);
  assert.equal(check(".;C:\\sc\\shims;C:\\sc\\bin"), false);
  assert.equal(check("C:\\sc\\shims;;C:\\sc\\bin"), true); // after the shims it no longer matters
  assert.equal(check("C:\\sc\\shims;C:\\sc\\bin", ["npm", "pip"]), false);
  assert.equal(
    check("C:\\sc\\shims;C:\\sc\\bin", ["npm"], "powershell", { ...WIN_INFO, hasBinary: false }),
    false,
  );
  assert.equal(
    check("C:\\sc\\shims;C:\\sc\\bin", ["npm"], "powershell", { ...WIN_INFO, hasShims: false }),
    false,
  );

  // Git Bash needs the POSIX shims, and `npx` has none here
  assert.equal(check("C:\\sc\\shims;C:\\sc\\bin", ["npm"], "bash"), false);
  assert.equal(check("C:\\sc\\posix-shims;C:\\sc\\bin", ["npm"], "bash"), true);
  assert.equal(check("C:\\sc\\posix-shims;C:\\sc\\bin", ["npx"], "bash"), false);
  assert.equal(
    check("C:\\sc\\posix-shims;C:\\sc\\bin", ["npm"], "bash", { ...WIN_INFO, hasPosixShims: false }),
    false,
  );
});

test("strict mode: another npm earlier on PATH is noticed", () => {
  withTemp((dir) => {
    const platform = process.platform;
    const P = platform === "win32" ? ";" : ":";
    const info = {
      ...WIN_INFO,
      availableShims: ["npm"],
      binDir: path.join(dir, "bin"),
      shimsDir: path.join(dir, "shims"),
    };
    const other = path.join(dir, "other");
    fs.mkdirSync(other);
    const shell = platform === "win32" ? "powershell" : "bash";
    const check = (): boolean =>
      isCurrentPathProtected(info, ["npm"], [other, info.shimsDir, info.binDir].join(P), platform, shell);
    assert.equal(check(), true);
    for (const name of platform === "win32" ? ["npm.cmd", "npm.ps1", "npm.exe", "npm"] : ["npm"]) {
      fs.writeFileSync(path.join(other, name), "");
      assert.equal(check(), false, name);
      fs.rmSync(path.join(other, name));
    }
  });
});

test("the prefix is built and recognized for each shell", () => {
  const cases = [
    [
      "powershell",
      "win32",
      'Remove-Item Function:\\npm,Function:\\npx -ErrorAction SilentlyContinue; $env:PATH = "C:\\sc\\shims;C:\\sc\\bin;" + $env:PATH; ',
      '$env:PATH = "C:\\sc\\shims;C:\\sc\\bin;" + $env:PATH; ',
    ],
    [
      "bash",
      "win32",
      `unset -f npm npx 2>/dev/null || true; export PATH='/c/sc/posix-shims:/c/sc/bin':"$PATH" && `,
      `export PATH='/c/sc/posix-shims:/c/sc/bin':"$PATH" && `,
    ],
    [
      "powershell",
      "linux",
      'Remove-Item Function:\\npm,Function:\\npx -ErrorAction SilentlyContinue; $env:PATH = "C:\\sc\\shims:C:\\sc\\bin:" + $env:PATH; ',
      '$env:PATH = "C:\\sc\\shims:C:\\sc\\bin:" + $env:PATH; ',
    ],
  ] as const;
  for (const [shell, platform, full, bare] of cases) {
    assert.equal(buildSafeChainPrefix(WIN_INFO, shell, ["npm", "npx", "npm", "no good"], platform), full);
    assert.equal(buildSafeChainPrefix(WIN_INFO, shell, [], platform), bare);
    assert.equal(stripExactSafeChainPrefix(`${full}npm i`, WIN_INFO, shell, platform), "npm i");
    assert.equal(stripExactSafeChainPrefix(`${bare}npm i`, WIN_INFO, shell, platform), "npm i");
    assert.equal(stripExactSafeChainPrefix("npm i", WIN_INFO, shell, platform), null);
    // Only the function part, or the prefix of another folder
    assert.equal(
      stripExactSafeChainPrefix(`${full.slice(0, -bare.length)}npm i`, WIN_INFO, shell, platform),
      null,
    );
    assert.equal(
      stripExactSafeChainPrefix(`${full.replaceAll("sc", "zz")}npm i`, WIN_INFO, shell, platform),
      null,
    );
  }
  // Already wrapped: run it as it is, output filter included, unless something else is in the line
  const wrapped = (rest: string): string =>
    evaluateCommand(`${cases[0][2]}${rest}`, {
      platform: "win32",
      shell: "powershell",
      safeChainInfo: WIN_INFO,
    }).action;
  assert.equal(wrapped("npm install x"), "allow");
  assert.equal(wrapped("npm install x | Select-Object -Last 5"), "allow");
  assert.equal(wrapped("npm install x; .\\run.ps1"), "deny");
  const odd = { ...WIN_INFO, shimsDir: "/a'b/$x", binDir: "/c`d" };
  assert.match(buildSafeChainPrefix(odd, "bash", [], "linux"), /^export PATH='\/a'\\''b\/\$x:\/c`d':/);
  assert.match(buildSafeChainPrefix(odd, "powershell", [], "linux"), /"\/a'b\/`\$x:\/c``d:"/);
});

test("the reason says what is missing", () => {
  const reason = (
    info: Partial<SafeChainInstallInfo>,
    mode: "hybrid" | "strict" = "hybrid",
    shell: "bash" | "powershell" = "powershell",
  ): string =>
    evaluateCommand("npm install x", {
      platform: "win32",
      shell,
      mode,
      envPath: "C:\\x",
      safeChainInfo: { ...WIN_INFO, ...info },
    }).reason ?? "";
  assert.match(reason({ hasBinary: false }), /binary \(C:\\sc\\bin\) not found/);
  assert.match(reason({ hasShims: false }), /Chain shims \(C:\\sc\\shims\) not found/);
  assert.match(reason({ hasBinary: false, hasShims: false }), /binary .* and shims /);
  assert.match(reason({}, "strict"), /Prepend 'C:\\sc\\shims'/);
  assert.match(reason({}, "strict", "bash"), /Prepend 'C:\\sc\\posix-shims'/);
  assert.match(reason({ hasPosixShims: false }, "hybrid", "bash"), /POSIX shims not found/);

  const strict = (envPath: string, mode: "hybrid" | "strict"): string =>
    evaluateCommand("npm install x", {
      platform: "win32",
      shell: "powershell",
      mode,
      envPath,
      safeChainInfo: WIN_INFO,
    }).action;
  assert.equal(strict("C:\\sc\\shims;C:\\sc\\bin", "strict"), "allow");
  assert.equal(strict("C:\\x;C:\\sc\\bin", "strict"), "deny");
  assert.equal(strict("C:\\sc\\shims;C:\\sc\\bin", "hybrid"), "rewrite"); // hybrid never trusts PATH
});
