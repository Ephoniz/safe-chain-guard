import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { safeChainRootOf, shimsFor } from "../src/policy/install.ts";
import { leadingActivation } from "../src/policy/virtualenv.ts";
import { evaluateCommand, isCurrentPathProtected } from "../src/policy.ts";
import { classifyPath, normalizeTargetFilePath, type PathContext } from "../src/protected.ts";
import { DIRECT_EXEC_TOOLS, MANAGERS } from "../src/tools/managers.ts";
import { isSimpleInstall } from "../src/tools/plain-install.ts";
import { detectSubcommand } from "../src/tools/subcommand.ts";
import type { SafeChainInstallInfo } from "../src/types.ts";

/** The smaller parts behind policy.ts, protected.ts and tools.ts. */

const words = (text: string): string[] => text.trim().split(/\s+/);

const INFO: SafeChainInstallInfo = {
  hasBinary: true,
  hasShims: true,
  hasPosixShims: true,
  availableShims: ["npm", "pip"],
  posixShims: ["npm"],
  binDir: "/home/pam/.safe-chain/bin",
  shimsDir: "/home/pam/.safe-chain/shims",
  posixShimsDir: "/home/pam/.safe-chain/posix-shims",
};

function withTemp(run: (dir: string) => void): void {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "scg-parts-")));
  try {
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("the lists of a package manager do not contradict each other", () => {
  for (const [tool, manager] of MANAGERS) {
    const { installs, harmless, installsWith, valueOptions, switches, plainInstalls } = manager;
    const both = (a: Iterable<string>, b?: { has(name: string): boolean }): string[] =>
      [...a].filter((name) => b?.has(name));
    assert.deepEqual(both(installs, harmless), [], `${tool}: installs and harmless`);
    assert.deepEqual(both(valueOptions, switches), [], `${tool}: options with and without a value`);
    const unknown = [...(plainInstalls ?? [])].filter(
      (name) => !installs.has(name) && !installsWith?.has(name),
    );
    assert.deepEqual(unknown, [], `${tool}: a plain install must be an install`);
    assert.equal(DIRECT_EXEC_TOOLS.has(tool), false, tool);
  }
});

test("options that a plain install may have, for each family of tools", () => {
  const options = words(`-D -E -O -P -S -B -r -q -v -U -y --save --save-dev --save-exact --save-optional
    --save-peer --save-prod --no-save --dev --peer --optional --exact --tilde --global --force --production
    --prod --frozen-lockfile --no-frozen-lockfile --immutable --frozen --locked --prefer-offline --offline
    --ignore-scripts --legacy-peer-deps --no-audit --no-fund --no-progress --silent --quiet --verbose
    --workspace-root --recursive --omit=dev --omit=optional --omit=peer --include=dev --include=optional
    --include=peer --upgrade --user --pre --no-cache-dir --no-deps --break-system-packages --all-extras
    --no-dev --no-interaction --no-root --without=docs --with=docs,test --extra=pg --group=dev`);
  const refused = (tool: string, list: string[]): string[] =>
    list.filter((option) => !isSimpleInstall(tool, ["install", option, "x"]));
  assert.deepEqual(refused("npm", [...options, "-g", "-f", "-w", "-W"]), []);
  // For Python tools `-r` needs a file, and these four take a value
  assert.deepEqual(refused("pip", [...options, "-g", "-f", "-w", "-W"]), ["-r", "-g", "-f", "-w", "-W"]);
  const unknown = ["--omit=all", "--with=a/b", "--extra=a,b", "--with", "--registry", "-X"];
  assert.deepEqual(refused("npm", unknown), unknown);
});

test("`pnpm env` downloads Node.js with each of its commands", () => {
  for (const command of ["env", "runtime", "rt"]) {
    for (const action of ["use", "add", "set"])
      assert.equal(detectSubcommand("pnpm", [command, action, "22"]), `${command} ${action}`);
  }
});

test("after `yarn workspaces foreach` the lone command decides", () => {
  for (const command of ["add", "init", "global", "set", "policies", "plugin"])
    assert.equal(detectSubcommand("yarn", ["workspaces", "foreach", "-A", command, "x"]), command);
  assert.equal(detectSubcommand("yarn", ["workspaces", "foreach", "-A", "exec", "x"]), null);
});

test("thousands of unknown options are read in one pass", () => {
  const start = performance.now();
  assert.equal(detectSubcommand("npm", words("--brand-new run ".repeat(7400))), null);
  assert.ok(performance.now() - start < 2000);
});

test("only a plain activation at the start of the line counts", () => {
  const bash = (command: string): string | null => leadingActivation(command, "bash");
  assert.equal(bash("source .venv/bin/activate && pip install x"), "source .venv/bin/activate && ");
  assert.equal(bash(" . venv/Scripts/activate; pip install x"), " . venv/Scripts/activate; ");
  assert.equal(bash("cd api && . venv/bin/activate && ls"), "cd api && . venv/bin/activate && ");
  for (const command of [
    "pip install x && . venv/bin/activate && ls",
    "source $VENV/bin/activate && ls",
    "source 'a b/bin/activate' && ls",
    "source $(x)/bin/activate && ls",
    "cd a; . venv/bin/activate && ls",
    "cd a && cd b && . venv/bin/activate && ls",
    ". venv/bin/activate || ls",
    ". venv/bin/activate.fish && ls",
    ".venv\\Scripts\\Activate.ps1; ls",
  ])
    assert.equal(bash(command), null, command);

  const powershell = (command: string): string | null => leadingActivation(command, "powershell");
  assert.equal(powershell(".venv\\Scripts\\Activate.ps1; ls"), ".venv\\Scripts\\Activate.ps1; ");
  assert.equal(powershell("& .\\v\\bin\\activate.ps1 ; ls"), "& .\\v\\bin\\activate.ps1 ; ");
  assert.equal(powershell("Set-Location a; . v/Scripts/Activate.ps1; ls")?.slice(-15), "/Activate.ps1; ");
  assert.equal(powershell("& $x\\Scripts\\Activate.ps1; ls"), null);
  assert.equal(powershell(".venv\\Scripts\\Activate.ps1 | ls"), null);
});

test("each shell has its own folder of shims", () => {
  const folder = (platform: NodeJS.Platform, shell: "bash" | "powershell"): string =>
    path.posix.basename(shimsFor(INFO, platform, shell).folder);
  assert.equal(folder("win32", "bash"), "posix-shims");
  assert.equal(folder("win32", "powershell"), "shims");
  assert.equal(folder("linux", "bash"), "shims");
  assert.deepEqual(shimsFor(INFO, "win32", "bash").tools, ["npm"]);
  assert.deepEqual(shimsFor({ ...INFO, posixShims: undefined }, "win32", "bash").tools, ["npm", "pip"]);

  assert.equal(safeChainRootOf({ ...INFO, binDir: "C:\\sc\\bin" }, "win32"), "C:\\sc");
  assert.equal(safeChainRootOf({ ...INFO, binDir: "C:\\sc\\bin" }, "linux"), undefined);
  assert.equal(safeChainRootOf(INFO, "linux"), "/home/pam/.safe-chain");
});

test("strict mode looks for the files that each Windows shell would start", () => {
  withTemp((dir) => {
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

test("the shell follows from the platform when nobody names it", () => {
  const rewritten = (platform: NodeJS.Platform): string =>
    evaluateCommand("npm install x", { platform, safeChainInfo: INFO }).rewrittenCommand ?? "";
  assert.match(rewritten("linux"), /^unset -f npm /);
  assert.match(rewritten("win32"), /^Remove-Item /);
});

test("drive letters and file addresses mean what the platform says", () => {
  const read = (p: string, platform: NodeJS.Platform): string =>
    normalizeTargetFilePath(p, "/home/pam", platform === "win32" ? "D:\\work" : "/work", platform);
  assert.equal(read("/c/x", "win32"), "c:\\x");
  assert.equal(read("file:///C:/x", "win32"), "c:\\x");
  if (process.platform !== "win32") {
    assert.equal(read("/c/x", "linux"), "/c/x");
    assert.equal(read("file:///C:/x", "linux"), "/C:/x");
  }
});

test("the path of a file is the one behind its links", { skip: process.platform === "win32" }, () => {
  withTemp((dir) => {
    fs.mkdirSync(path.join(dir, "real"));
    fs.symlinkSync("real", path.join(dir, "link"));
    const read = (platform: NodeJS.Platform): string =>
      path.basename(path.dirname(normalizeTargetFilePath("link/new.txt", "/home/pam", dir, platform)));
    assert.equal(read(process.platform), "real");
    // Paths of another platform are only text
    assert.equal(read(process.platform === "darwin" ? "linux" : "darwin"), "link");
  });
});

test("a wildcard that reaches more than one thing counts as the worst of them", () => {
  // Not the platform of this machine, so that nothing is looked up on disk
  const platform = process.platform === "darwin" ? "linux" : "darwin";
  const ctx: PathContext = { platform, homeDir: "/home/pam", cwd: "/work" };
  // The folder .safe-chain itself, and .codex, which only holds a protected file
  const hit = classifyPath("~/.*", ctx, { glob: true });
  assert.deepEqual(hit, { kind: "safe-chain", relation: "inside" });
});
