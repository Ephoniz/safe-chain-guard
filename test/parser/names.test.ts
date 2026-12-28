import assert from "node:assert/strict";
import test from "node:test";
import { withoutTrailingSlashes } from "../../src/parser/names.ts";
import { extractRawBinaryName, normalizeExecutableName } from "../../src/parser.ts";

test("the name of a program is read without its folder, extension and upper case", () => {
  assert.equal(normalizeExecutableName("/usr/local/bin/npm"), "npm");
  assert.equal(normalizeExecutableName("C:\\Program Files\\nodejs\\npm.cmd"), "npm");
  assert.equal(normalizeExecutableName("C:\\Program Files\\nodejs\\npm.ps1"), "npm");
  assert.equal(normalizeExecutableName("PIP3.EXE"), "pip3");
});

test("the exact name keeps the version, the normalized one is the package manager", () => {
  for (const [raw, exact, name] of [
    ["npm", "npm", "npm"],
    ["/a/b/NPM.cmd", "npm", "npm"],
    ["C:\\x\\pip3.12.exe", "pip3.12", "pip3"],
    ["\\npm", "npm", "npm"],
    ["pnpm@9.1", "pnpm@9.1", "pnpm"],
    ["npx-cli.js", "npx-cli", "npx"],
    ["yarn-4.1.0.cjs", "yarn-4.1.0", "yarn"],
    ["yarnpkg", "yarnpkg", "yarn"],
    ["yarn-berry.js", "yarn-berry", "yarn"],
    ["@scope", "@scope", "@scope"],
    ["/npm", "npm", "npm"],
  ] as const) {
    assert.deepEqual([extractRawBinaryName(raw), normalizeExecutableName(raw)], [exact, name], raw);
  }
});

test("slashes at the end of a path are cut", () => {
  assert.equal(withoutTrailingSlashes("a/b\\//"), "a/b");
  assert.equal(withoutTrailingSlashes("//"), "");
  assert.equal(withoutTrailingSlashes("a"), "a");
});
