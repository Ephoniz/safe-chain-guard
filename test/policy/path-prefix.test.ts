import assert from "node:assert/strict";
import test from "node:test";
import {
  buildSafeChainPrefix,
  evaluateCommand,
  stripExactSafeChainPrefix,
  toPosixPath,
} from "../../src/policy.ts";
import { safeChainIn, WINDOWS } from "../support/computers.ts";
import { decide } from "../support/decisions.ts";

/** The text that is put before an install, so that the shims come first on PATH. */

test("a Windows folder is written as Git Bash writes it", () => {
  assert.equal(toPosixPath("C:\\Users\\Pam\\.safe-chain\\shims"), "/c/Users/Pam/.safe-chain/shims");
  assert.equal(toPosixPath("/home/pam/.safe-chain/bin"), "/home/pam/.safe-chain/bin");
});

test("an install in PowerShell gets the shims and the program of Safe Chain on PATH", () => {
  const { action, rewrittenCommand = "" } = evaluateCommand("npm install dunder-mifflin-ui", WINDOWS);
  assert.equal(action, "rewrite");
  assert.ok(rewrittenCommand.includes("Remove-Item Function:\\npm -ErrorAction SilentlyContinue;"));
  assert.ok(
    rewrittenCommand.includes("C:\\Users\\Pam\\.safe-chain\\shims;C:\\Users\\Pam\\.safe-chain\\bin;"),
  );
  assert.ok(rewrittenCommand.endsWith("npm install dunder-mifflin-ui"));
});

test("an install in Git Bash gets the shims for Git Bash", () => {
  const { action, rewrittenCommand } = evaluateCommand("pip install wuphf-notify", {
    ...WINDOWS,
    shell: "bash",
  });
  assert.equal(action, "rewrite");
  assert.equal(
    rewrittenCommand,
    `unset -f pip 2>/dev/null || true; export PATH='/c/Users/Pam/.safe-chain/posix-shims:/c/Users/Pam/.safe-chain/bin':"$PATH" && pip install wuphf-notify`,
  );
});

test("a command that was rewritten before is not rewritten again", () => {
  const rewritten =
    'Remove-Item Function:\\npm -ErrorAction SilentlyContinue; $env:PATH = "C:\\Users\\Pam\\.safe-chain\\shims;C:\\Users\\Pam\\.safe-chain\\bin;" + $env:PATH; npm install dunder-mifflin-ui';
  assert.equal(decide(rewritten, WINDOWS), "allow");
});

test("the prefix does not excuse what comes after it", () => {
  const prefix = `unset -f npm 2>/dev/null || true; export PATH='/home/pam/.safe-chain/shims:/home/pam/.safe-chain/bin':"$PATH" && `;
  assert.equal(decide(`${prefix}/usr/bin/npm install threat-level-midnight`), "deny");
});

/** Safe Chain in a short folder, with fewer tools for Git Bash than for PowerShell. */
const SAFE_CHAIN = { ...safeChainIn("C:\\sc"), availableShims: ["npm", "npx"], posixShims: ["npm"] };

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
    assert.equal(buildSafeChainPrefix(SAFE_CHAIN, shell, ["npm", "npx", "npm", "no good"], platform), full);
    assert.equal(buildSafeChainPrefix(SAFE_CHAIN, shell, [], platform), bare);
    assert.equal(stripExactSafeChainPrefix(`${full}npm i`, SAFE_CHAIN, shell, platform), "npm i");
    assert.equal(stripExactSafeChainPrefix(`${bare}npm i`, SAFE_CHAIN, shell, platform), "npm i");
    assert.equal(stripExactSafeChainPrefix("npm i", SAFE_CHAIN, shell, platform), null);
    // Only the function part, or the prefix of another folder
    assert.equal(
      stripExactSafeChainPrefix(`${full.slice(0, -bare.length)}npm i`, SAFE_CHAIN, shell, platform),
      null,
    );
    assert.equal(
      stripExactSafeChainPrefix(`${full.replaceAll("sc", "zz")}npm i`, SAFE_CHAIN, shell, platform),
      null,
    );
  }
  // Already wrapped: run it as it is, output filter included, unless something else is in the line
  const wrapped = (rest: string): string =>
    evaluateCommand(`${cases[0][2]}${rest}`, {
      platform: "win32",
      shell: "powershell",
      safeChainInfo: SAFE_CHAIN,
    }).action;
  assert.equal(wrapped("npm install x"), "allow");
  assert.equal(wrapped("npm install x | Select-Object -Last 5"), "allow");
  assert.equal(wrapped("npm install x; .\\run.ps1"), "deny");
  const odd = { ...SAFE_CHAIN, shimsDir: "/a'b/$x", binDir: "/c`d" };
  assert.match(buildSafeChainPrefix(odd, "bash", [], "linux"), /^export PATH='\/a'\\''b\/\$x:\/c`d':/);
  assert.match(buildSafeChainPrefix(odd, "powershell", [], "linux"), /"\/a'b\/`\$x:\/c``d:"/);
});

test("the shell follows from the platform when nobody names it", () => {
  const rewritten = (platform: NodeJS.Platform): string =>
    evaluateCommand("npm install x", { platform, safeChainInfo: safeChainIn("/home/pam/.safe-chain") })
      .rewrittenCommand ?? "";
  assert.match(rewritten("linux"), /^unset -f npm /);
  assert.match(rewritten("win32"), /^Remove-Item /);
});
