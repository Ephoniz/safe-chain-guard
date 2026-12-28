import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

/** Readability rules that the linter does not have, for the code and for the tests. */

interface TextFile {
  name: string;
  lines: string[];
}

function readFolder(folder: "src" | "test"): TextFile[] {
  const root = fileURLToPath(new URL(`../${folder}`, import.meta.url));
  return fs
    .readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".ts"))
    .map((name) => ({
      name: `${folder}/${name.replaceAll("\\", "/")}`,
      lines: fs.readFileSync(path.join(root, name), "utf8").split("\n"),
    }));
}

const SOURCES = readFolder("src");
// Without this file, which has to name what it looks for
const TESTS = readFolder("test").filter(({ name }) => name !== "test/structure.test.ts");

const find = (files: TextFile[], wrong: RegExp): string[] =>
  files.flatMap(({ name, lines }) =>
    lines.flatMap((line, i) => (wrong.test(line) ? [`${name}:${i + 1} ${line.trim().slice(0, 60)}`] : [])),
  );

const longerThan = (files: TextFile[], limit: number): string[] =>
  files
    .filter(({ lines }) => lines.length > limit)
    .map(({ name, lines }) => `${name}: ${lines.length} lines`);

test("files are short enough to read", () => {
  assert.deepEqual(longerThan(SOURCES, 400), []);
  assert.deepEqual(longerThan(TESTS, 500), []);
  assert.deepEqual(find(SOURCES, /^.{121}/), []);
});

test("comments and test titles make sense without knowing the history of the project", () => {
  // Codes of old reports, such as the letter F and a number
  assert.deepEqual(find([...SOURCES, ...TESTS], /(?:\/\/|\*|\btest\().*\b[BCFHLM]\d{1,2}\b/), []);
  assert.deepEqual(find([...SOURCES, ...TESTS], /\b(?:TODO|FIXME|XXX|HACK)\b|biome-ignore/), []);
});

test("a test is in the folder of the part it tests, or with the known ways around the guard", () => {
  const foldersOf = (files: TextFile[]): Set<string> =>
    new Set(files.map(({ name }) => name.split("/")).flatMap(([, folder, file]) => (file && folder) || []));
  const known = foldersOf(SOURCES).add("bypasses").add("support");
  assert.deepEqual(
    [...foldersOf(TESTS)].filter((folder) => !known.has(folder)),
    [],
  );
});

test("tests that start programs are in files called *.slow.test.ts, which quick runs leave out", () => {
  const quick = TESTS.filter(({ name }) => name.endsWith(".test.ts") && !name.endsWith(".slow.test.ts"));
  assert.deepEqual(find(quick, /from "(?:node:child_process|.*\/command-line\.ts)"/), []);
});
