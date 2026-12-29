import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { shimsFor } from "../../src/policy/install.ts";
import { evaluateCommand, isCurrentPathProtected } from "../../src/policy.ts";
import type { PolicyOptions, SafeChainInstallInfo } from "../../src/types.ts";
import { LINUX, safeChainIn } from "../support/computers.ts";
import { decide } from "../support/decisions.ts";
import { withTempFolder } from "../support/folders.ts";

/** Strict mode never rewrites: an install only runs when PATH has the shims first already. */

test("strict mode denies an install when PATH is not protected yet", () => {
  const strict: PolicyOptions = { ...LINUX, mode: "strict" };
  const unprotected = evaluateCommand("npm install express", { ...strict, pathAlreadyProtected: false });
  assert.equal(unprotected.action, "deny");
  assert.match(unprotected.reason, /Strict mode/i);
  assert.equal(decide("npm install express", { ...strict, pathAlreadyProtected: true }), "allow");
});

/** Safe Chain in a short folder, with fewer tools for Git Bash than for PowerShell. */
const SAFE_CHAIN = { ...safeChainIn("C:\\sc"), availableShims: ["npm", "npx"], posixShims: ["npm"] };

test("PATH counts as protected only when the right shims come first", () => {
  const check = (
    envPath: string,
    tools = ["npm"],
    shell: "bash" | "powershell" = "powershell",
    info = SAFE_CHAIN,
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
    check("C:\\sc\\shims;C:\\sc\\bin", ["npm"], "powershell", { ...SAFE_CHAIN, hasBinary: false }),
    false,
  );
  assert.equal(
    check("C:\\sc\\shims;C:\\sc\\bin", ["npm"], "powershell", { ...SAFE_CHAIN, hasShims: false }),
    false,
  );

  // Git Bash needs the POSIX shims, and `npx` has none here
  assert.equal(check("C:\\sc\\shims;C:\\sc\\bin", ["npm"], "bash"), false);
  assert.equal(check("C:\\sc\\posix-shims;C:\\sc\\bin", ["npm"], "bash"), true);
  assert.equal(check("C:\\sc\\posix-shims;C:\\sc\\bin", ["npx"], "bash"), false);
  assert.equal(
    check("C:\\sc\\posix-shims;C:\\sc\\bin", ["npm"], "bash", { ...SAFE_CHAIN, hasPosixShims: false }),
    false,
  );
});

test("an entry that means the current folder may not come before the shims", () => {
  const { safeChainInfo } = LINUX;
  const shimsFirst = `${safeChainInfo.shimsDir}:${safeChainInfo.binDir}:/usr/bin`;
  const check = (envPath: string): boolean =>
    isCurrentPathProtected(safeChainInfo, ["npm"], envPath, "linux");
  assert.equal(check(shimsFirst), true);
  assert.equal(check(`:${shimsFirst}`), false);
  assert.equal(check(`node_modules/.bin:${shimsFirst}`), false);
});

test("another npm earlier on PATH is noticed", () => {
  withTempFolder((dir) => {
    const platform = process.platform;
    const P = platform === "win32" ? ";" : ":";
    const info = {
      ...SAFE_CHAIN,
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

test("a folder with a real npm may come after the shims, not before them", () => {
  withTempFolder((tmp) => {
    const shims = path.join(tmp, ".safe-chain", "shims");
    const bin = path.join(tmp, ".safe-chain", "bin");
    const realNode = path.join(tmp, "nodejs");
    fs.mkdirSync(shims, { recursive: true });
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(realNode, { recursive: true });

    const isWin = process.platform === "win32";
    const npmFile = isWin ? "npm.cmd" : "npm";
    const scFile = isWin ? "safe-chain.exe" : "safe-chain";
    fs.writeFileSync(path.join(shims, npmFile), "safe-chain npm");
    fs.writeFileSync(path.join(bin, scFile), "binary");
    fs.writeFileSync(path.join(realNode, npmFile), "real npm");

    const info = { ...safeChainIn(path.join(tmp, ".safe-chain")), availableShims: ["npm"] };

    const sep = isWin ? ";" : ":";
    assert.equal(isCurrentPathProtected(info, ["npm"], [shims, bin, realNode].join(sep)), true);
    assert.equal(isCurrentPathProtected(info, ["npm"], [realNode, shims, bin].join(sep)), false);
    // The program of Safe Chain is missing
    assert.equal(isCurrentPathProtected(info, ["npm"], [shims, realNode].join(sep)), false);
  });
});

const INFO: SafeChainInstallInfo = {
  ...LINUX.safeChainInfo,
  availableShims: ["npm", "pip"],
  posixShims: ["npm"],
};

test("strict mode looks for the files that each Windows shell would start", () => {
  withTempFolder((dir) => {
    const isProtected = (shell: "bash" | "powershell"): boolean => {
      const envPath = [dir, shimsFor(INFO, "win32", shell).folder, INFO.binDir].join(";");
      return isCurrentPathProtected(INFO, ["npm"], envPath, "win32", shell);
    };
    const shadowedBy: Record<string, string[]> = { powershell: [], bash: [] };
    for (const file of ["npm", "npm.exe", "npm.cmd", "npm.bat", "npm.ps1", "npm.txt"]) {
      fs.writeFileSync(path.join(dir, file), "");
      for (const shell of ["powershell", "bash"] as const)
        if (!isProtected(shell)) shadowedBy[shell]?.push(file);
      fs.rmSync(path.join(dir, file));
    }
    assert.deepEqual(shadowedBy, {
      powershell: ["npm", "npm.exe", "npm.cmd", "npm.bat", "npm.ps1"],
      bash: ["npm", "npm.exe"],
    });
  });
  // PowerShell unless told otherwise
  assert.equal(isCurrentPathProtected(INFO, ["npm"], `${INFO.shimsDir};${INFO.binDir}`, "win32"), true);
  // On Linux this is a relative path
  const envPath = ["\\tools", INFO.shimsDir, INFO.binDir].join(":");
  assert.equal(isCurrentPathProtected(INFO, ["npm"], envPath, "linux", "bash"), false);
});
