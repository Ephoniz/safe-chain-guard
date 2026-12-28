import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { runDoctor } from "../../src/doctor.ts";
import {
  BINARY,
  BINARY_ON_PATH,
  binDir,
  computer,
  GIT_BASH_SHIMS,
  HOOKS,
  installGuard,
  NPM,
  PLATFORMS,
  printed,
  SHIMS,
} from "../support/doctor.ts";
import { installSafeChain, withTempFolder } from "../support/folders.ts";

/** The report as a whole. support/doctor.ts explains the simulated computers. */

test("a protected computer passes every check, and nothing else is reported", () => {
  const expected = {
    linux: [BINARY, SHIMS, NPM.linux, BINARY_ON_PATH, HOOKS],
    win32: [BINARY, SHIMS, NPM.win32, BINARY_ON_PATH, GIT_BASH_SHIMS, HOOKS],
  };
  for (const platform of PLATFORMS) {
    withTempFolder((home) => {
      installSafeChain(home, platform);
      installGuard(home, platform);
      const report = runDoctor(home, platform, computer(home));
      const results = report.checks.map((check) => `${check.status}: ${check.name}`);
      assert.deepEqual(
        results,
        expected[platform].map((name) => `pass: ${name}`),
      );
      assert.equal(report.healthy, true);
      assert.equal(report.platform, platform);
      assert.equal(report.safeChain.binDir, binDir(home));
    });
  }
});

test("a computer without Safe Chain or hooks is not healthy", () => {
  const nothing = printed("");
  for (const platform of PLATFORMS) {
    withTempFolder((home) => {
      const empty = computer(home, { npm: nothing, safeChain: nothing, gitBash: null });
      const report = runDoctor(home, platform, empty);
      assert.deepEqual(
        report.checks.map((c) => c.status),
        ["fail", "fail", "warn", "warn", "warn"],
      );
      assert.equal(report.healthy, false);
    });
  }
});

test("warnings alone do not make the report unhealthy, one failure does", () => {
  withTempFolder((home) => {
    installSafeChain(home, "linux");
    const machine = computer(home, { npm: printed("/usr/bin/npm"), safeChain: printed("") });
    const warned = runDoctor(home, "linux", machine);
    assert.deepEqual(
      warned.checks.map((c) => c.status),
      ["pass", "pass", "warn", "warn", "warn"],
    );
    assert.equal(warned.healthy, true);

    fs.rmSync(binDir(home), { recursive: true });
    const failed = runDoctor(home, "linux", machine);
    assert.deepEqual(
      failed.checks.map((c) => c.status),
      ["fail", "pass", "warn", "warn", "warn"],
    );
    assert.equal(failed.healthy, false);
  });
});
