import assert from "node:assert/strict";
import test from "node:test";
import { isSafeChainProgram, isShimPath } from "../../src/parser/safe-chain-folders.ts";
import { SAFE_CHAIN_FOLDERS } from "../support/parser.ts";

test("Safe Chain's own programs are known by their folder", () => {
  for (const file of ["/home/pam/.safe-chain/shims/npm", "~/.safe-chain/shims/npm"]) {
    assert.equal(isShimPath(file, SAFE_CHAIN_FOLDERS), true, file);
  }
  for (const file of [
    "c:/users/pam/.safe-chain/posix-shims/npm",
    "/c/Users/Pam/.safe-chain/posix-shims/npm",
  ]) {
    assert.equal(isShimPath(file, SAFE_CHAIN_FOLDERS), true, file);
  }
  for (const file of [
    "/home/pam/.safe-chain/bin/npm",
    "/home/pam/.safe-chain/shims/x/npm",
    "/home/pam/.safe-chain/shims/../shims/npm",
    "/x/.safe-chain/shims/npm",
    "npm",
  ]) {
    assert.equal(isShimPath(file, SAFE_CHAIN_FOLDERS), false, file);
  }
  // Without an installation the default folder counts, but only as a full path
  assert.equal(isShimPath("/usr/x/.safe-chain/shims/npm", { homeDir: "/home/pam" }), true);
  assert.equal(isShimPath("x/.safe-chain/shims/npm", { homeDir: "/home/pam" }), false);
  assert.equal(isShimPath("/usr/x/safe-chain/shims/npm", { homeDir: "/home/pam", shimsDir: "" }), false);

  assert.equal(isSafeChainProgram("Safe-Chain.exe", SAFE_CHAIN_FOLDERS), true);
  assert.equal(isSafeChainProgram("/home/pam/.safe-chain/bin/safe-chain", SAFE_CHAIN_FOLDERS), true);
  assert.equal(isSafeChainProgram("/home/pam/.safe-chain/bin/other", SAFE_CHAIN_FOLDERS), false);
  assert.equal(isSafeChainProgram("./safe-chain", SAFE_CHAIN_FOLDERS), false);
});
