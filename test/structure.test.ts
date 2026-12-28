import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** Readability rules that the linter does not have. */

const root = fileURLToPath(new URL("../src", import.meta.url));
const files = fs
  .readdirSync(root, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".ts"))
  .map((name) => ({ name, lines: fs.readFileSync(path.join(root, name), "utf8").split("\n") }));

const find = (wrong: (line: string) => boolean): string[] =>
  files.flatMap(({ name, lines }) =>
    lines.flatMap((line, i) => (wrong(line) ? [`${name}:${i + 1} ${line.trim().slice(0, 60)}`] : [])),
  );

test("source files are short enough to read", () => {
  assert.deepEqual(
    files
      .filter(({ lines }) => lines.length > 400)
      .map(({ name, lines }) => `${name}: ${lines.length} lines`),
    [],
  );
  assert.deepEqual(
    find((line) => line.length > 120),
    [],
  );
});

test("comments make sense without knowing the history of the project", () => {
  assert.deepEqual(
    find((line) => /(?:\/\/|\*).*\b[BCFHLM]\d{1,2}\b/.test(line)),
    [],
  );
  assert.deepEqual(
    find((line) => /\b(?:TODO|FIXME|XXX|HACK)\b|biome-ignore/.test(line)),
    [],
  );
});
