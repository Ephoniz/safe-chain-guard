import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { runDoctor } from "../../src/doctor.ts";
import type { DoctorReport } from "../../src/types.ts";
import {
  BINARY,
  binDir,
  computer,
  detailOf,
  fixFor,
  npmShim,
  outcome,
  PLATFORMS,
  type Platform,
  posixShimsDir,
  SHIMS,
  SHIMS_UP_TO_DATE,
  shimsDir,
} from "../support/doctor.ts";
import { installSafeChain, withTempFolder, writeFile } from "../support/folders.ts";

/** The files of Safe Chain itself: its program and its shims. */

test("the binary of Safe Chain is looked for in its own folder", () => {
  for (const platform of PLATFORMS) {
    withTempFolder((home) => {
      const missing = runDoctor(home, platform, computer(home));
      assert.equal(outcome(missing, BINARY), `fail: Not found in ${binDir(home)}`);
      assert.match(fixFor(missing, BINARY), /^Install Aikido Safe Chain from https:/);

      installSafeChain(home, platform);
      const binary = path.join(binDir(home), platform === "win32" ? "safe-chain.exe" : "safe-chain");
      assert.equal(outcome(runDoctor(home, platform, computer(home)), BINARY), `pass: Found at ${binary}`);
    });
  }
});

test("shims must exist and call Safe Chain", () => {
  for (const platform of PLATFORMS) {
    withTempFolder((home) => {
      const shim = npmShim(home, platform);
      const examine = (): DoctorReport => runDoctor(home, platform, computer(home));

      assert.equal(outcome(examine(), SHIMS), `fail: No shims found in ${shimsDir(home)}`);
      assert.match(fixFor(examine(), SHIMS), /^Run 'safe-chain setup-ci'/);

      installSafeChain(home, platform);
      assert.equal(outcome(examine(), SHIMS), "pass: Found 2 shims, and all of them mention safe-chain");
      assert.equal(detailOf(examine(), SHIMS), "npm, pip. Doctor reads these files, it does not run them.");
      assert.equal(fixFor(examine(), SHIMS), "none");

      fs.writeFileSync(shim, "exec /opt/Safe-Chain npm");
      assert.match(outcome(examine(), SHIMS), /^pass/, "upper and lower case are the same");

      fs.writeFileSync(shim, "exec /usr/bin/npm");
      const tampered = "does not reference 'safe-chain' — shim may have been tampered with!";
      assert.equal(outcome(examine(), SHIMS), `fail: ${shim} ${tampered}`);
      assert.match(fixFor(examine(), SHIMS), /^Re-run 'safe-chain setup-ci'/);
      assert.equal(examine().healthy, false);

      fs.rmSync(shim);
      assert.equal(outcome(examine(), SHIMS), `fail: Expected shim ${shim} does not exist.`);

      fs.mkdirSync(shim); // a folder: it exists, but reading it fails
      assert.ok(outcome(examine(), SHIMS).startsWith(`fail: Could not read ${shim}: `));
    });
  }
});

test("one shim that does not call Safe Chain is enough to fail", () => {
  for (const platform of PLATFORMS) {
    withTempFolder((home) => {
      installSafeChain(home, platform);
      const extension = platform === "win32" ? ".cmd" : "";
      const examine = (): DoctorReport => runDoctor(home, platform, computer(home));
      const problem = (tool: string): string =>
        `${path.join(shimsDir(home), tool)} does not reference 'safe-chain' — shim may have been tampered with!`;

      writeFile(path.join(shimsDir(home), `pip${extension}`), "exec /usr/bin/pip");
      assert.equal(outcome(examine(), SHIMS), `fail: ${problem(`pip${extension}`)}`);
      assert.equal(detailOf(examine(), SHIMS), "none");
      assert.equal(examine().healthy, false);

      // Windows would start this one before npm.cmd
      writeFile(path.join(shimsDir(home), "npm.exe"), "MZ");
      assert.equal(outcome(examine(), SHIMS), `fail: ${problem("npm.exe")}`);
      assert.equal(detailOf(examine(), SHIMS), problem(`pip${extension}`));

      installSafeChain(home, platform);
      fs.rmSync(path.join(shimsDir(home), "npm.exe"));
      writeFile(path.join(shimsDir(home), ".DS_Store"), "made by the Finder of macOS");
      assert.match(outcome(examine(), SHIMS), /^pass/);
    });
  }
});

test("the copy of the shims for Git Bash must have every tool", () => {
  withTempFolder((home) => {
    installSafeChain(home, "win32");
    const examine = (platform: Platform): string =>
      outcome(runDoctor(home, platform, computer(home)), SHIMS_UP_TO_DATE);

    assert.equal(examine("win32"), "not reported", "without a copy, the Git Bash check already says so");
    writeFile(path.join(posixShimsDir(home), "yarn"), "exec safe-chain yarn");
    assert.equal(examine("win32"), `fail: Missing in ${posixShimsDir(home)}: npm, pip`);
    writeFile(path.join(posixShimsDir(home), "npm"), "exec safe-chain npm");
    assert.equal(examine("win32"), `fail: Missing in ${posixShimsDir(home)}: pip`);
    assert.match(fixFor(runDoctor(home, "win32", computer(home)), SHIMS_UP_TO_DATE), /install --claude/);
    assert.equal(examine("linux"), "not reported", "only Windows uses this folder");
    const pip = path.join(posixShimsDir(home), "pip");
    writeFile(pip, "exec /usr/bin/pip");
    const tampered = "does not reference 'safe-chain' — shim may have been tampered with!";
    assert.equal(examine("win32"), `fail: ${pip} ${tampered}`);
    assert.match(fixFor(runDoctor(home, "win32", computer(home)), SHIMS_UP_TO_DATE), /install --claude/);
    writeFile(pip, "exec safe-chain pip");
    assert.equal(examine("win32"), "not reported");
  });
});
