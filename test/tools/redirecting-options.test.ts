import assert from "node:assert/strict";
import test from "node:test";
import { findUnsafeInstallFlag } from "../../src/tools.ts";
import { words } from "../support/lists.ts";

/** Options that make an install fetch its packages from somewhere else. */

test("options that redirect an install are found, also when they are cut short", () => {
  const bad =
    words(`--registry=x --registry --index-url --extra-index-url --extra-index --index --default-index --find-links --userconfig --globalconfig
    --config-file --proxy --https-proxy --http-proxy --noproxy --no-proxy --strict-ssl --no-strict-ssl --cafile --ca --cert --client-cert
    --trusted-host --allow-insecure-host --script-shell --node-options --use-yarnrc --safe-chain-skip-minimum-package-age --@s:registry=x --//host/:_auth=x --REGISTRY`);
  assert.deepEqual(
    bad.filter((f) => findUnsafeInstallFlag("npm", ["install", f]) !== f),
    [],
  );
  assert.equal(findUnsafeInstallFlag("npm", ["install", "registry", "--save-dev", "-i", "-f"]), null);
  for (const flag of [
    "-ihttps://x",
    "-i",
    "-f",
    "--ind",
    "--extra-i=x",
    "--find",
    "--prox",
    "--trus",
    "--python",
  ]) {
    assert.equal(findUnsafeInstallFlag("pip", [flag]), flag);
    assert.equal(findUnsafeInstallFlag("pip3", [flag]), flag);
  }
  assert.equal(findUnsafeInstallFlag("uv", ["-i"]), "-i");
  assert.equal(findUnsafeInstallFlag("uv", ["--python"]), null);
  assert.equal(findUnsafeInstallFlag("pip", ["-r", "x.txt", "--user"]), null);
});
