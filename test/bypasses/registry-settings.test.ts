import assert from "node:assert/strict";
import test from "node:test";
import { changesRegistryConfig } from "../../src/tools.ts";
import { expectAll } from "../support/decisions.ts";

/**
 * Commands that change where later installs get their packages, with options in front of the command.
 * The lines for npm 10.9, pnpm 10.28 (`-C`), yarn 1.22 and pip 26.3 were run: they changed the registry.
 */

test("a registry change does not hide behind options or Python", () => {
  expectAll("deny", [
    "npm --prefix web config set registry http://evil",
    "npm -C web config set registry http://evil",
    "npm --location user config set registry http://evil",
    "npm config --location user set registry http://evil",
    "npm config set --location user registry http://evil",
    "npm -g config set registry http://evil",
    "npm --prefix web set registry=http://evil",
    "pnpm -C web config set registry http://evil",
    "pnpm --filter web config set registry http://evil",
    "yarn --cwd web config set registry http://evil",
    "poetry -C web config repositories.x http://evil",
    "poetry --directory web source add x http://evil",
    "pip --log x.log config set global.index-url http://evil",
    "pip config --user set global.index-url http://evil",
    "python3 -m pip config set global.index-url http://evil",
    "python -m pip config --user set global.extra-index-url http://evil",
    "py -3.12 -m pip config set global.index-url http://evil",
    "python3 -m poetry config repositories.x http://evil",
  ]);
});

test("other settings and reading stay allowed", () => {
  expectAll("allow", [
    "npm --prefix web config get registry",
    "npm config --location user get registry",
    "npm --prefix config run set registry",
    "npm --prefix web run config set registry",
    "yarn --cwd web config get registry",
    "python3 -m pip config list",
    "python3 -m pip config get global.index-url",
    "python3 -m pip config set global.timeout 60",
    "python3 -m pytest config set registry",
    "python3 manage.py config set registry",
  ]);
});

test("an unknown option before the command changes nothing", () => {
  const changes = (line: string): boolean => changesRegistryConfig("npm", line.split(" "));
  assert.ok(changes("--unknown config set registry x"));
  assert.ok(changes("config --unknown set registry x"));
  assert.equal(changes(""), false);
});
