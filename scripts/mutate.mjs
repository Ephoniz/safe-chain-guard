// Mutation testing: do the tests fail when the code is wrong?
//
// Each mutant is a copy of the project with one small bug in src/ (a condition that is always true, a
// check that is skipped, a missing name in a list...). The test suite runs against it. If the tests
// still pass, that bug would go unnoticed: the mutant "survived".
//
// Usage: npm run mutate -- [--file src/policy.ts] [--sample 200] [--seed 1] [--jobs 4] [--quick] [--count] [--min 85]
//   --file   one file or folder instead of all of src/
//   --quick  skip the *.slow.test.ts files: faster, with a few more survivors
//   --count  only say how many bugs are possible in each file
//   --min    fail when less than this percentage is caught
// A survivor is not always a missing test: some changes make no difference to the result.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";
import { seeded } from "./random.mjs";

const root = path.resolve(import.meta.dirname, "..");
const has = (name) => process.argv.includes(`--${name}`);
const option = (name, fallback) =>
  has(name) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : fallback;
const jobs = Number(option("jobs", os.availableParallelism()));
const sample = Number(option("sample", 0));

const SWAPS = {
  "&&": "||",
  "||": "&&",
  "===": "!==",
  "!==": "===",
  "<": "<=",
  ">": ">=",
  "<=": "<",
  ">=": ">",
};
const { SyntaxKind } = ts;

/** For each kind of code: the small bugs that can be put in it, as [node, replacement, description]. */
const BUGS = [
  (node) => {
    if (!ts.isIfStatement(node) && !ts.isConditionalExpression(node)) return [];
    const condition = ts.isIfStatement(node) ? node.expression : node.condition;
    return [
      [condition, "true", "condition always true"],
      [condition, "false", "condition always false"],
    ];
  },
  (node, source) => {
    if (!ts.isBinaryExpression(node)) return [];
    const operator = node.operatorToken.getText(source);
    return SWAPS[operator]
      ? [[node.operatorToken, SWAPS[operator], `${operator} becomes ${SWAPS[operator]}`]]
      : [];
  },
  (node) => {
    const removable =
      ts.isExpressionStatement(node) &&
      (ts.isCallExpression(node.expression) || ts.isBinaryExpression(node.expression));
    return removable ? [[node, ";", "statement removed"]] : [];
  },
  (node) => {
    if (!ts.isReturnStatement(node) || !node.expression) return [];
    if (node.expression.kind === SyntaxKind.TrueKeyword) return [[node.expression, "false", "returns false"]];
    if (node.expression.kind === SyntaxKind.FalseKeyword) return [[node.expression, "true", "returns true"]];
    return [];
  },
  // One name less in a list: set("npm npx ...")
  (node, source) => {
    if (!ts.isCallExpression(node) || !/^(?:set|words)$/.test(node.expression.getText(source))) return [];
    const [list] = node.arguments;
    if (!list || !ts.isStringLiteralLike(list)) return [];
    const words = list.text.split(/\s+/).filter(Boolean);
    return words.map((word) => [
      list,
      JSON.stringify(words.filter((w) => w !== word).join(" ")),
      `'${word}' missing from the list`,
    ]);
  },
];

const isTypeOnly = (node) =>
  ts.isTypeNode(node) ||
  ts.isInterfaceDeclaration(node) ||
  ts.isTypeAliasDeclaration(node) ||
  ts.isImportDeclaration(node);

/** Every single-bug variant of a file. */
function mutantsOf(file) {
  const text = fs.readFileSync(path.join(root, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const mutants = [];
  const visit = (node) => {
    if (isTypeOnly(node)) return;
    for (const [target, replacement, what] of BUGS.flatMap((bugsIn) => bugsIn(node, source))) {
      const [start, end] = [target.getStart(source), target.getEnd()];
      mutants.push({
        file,
        start,
        what,
        line: source.getLineAndCharacterOfPosition(start).line + 1,
        before: text.slice(start, end).replace(/\s+/g, " ").slice(0, 110),
        content: text.slice(0, start) + replacement + text.slice(end),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return mutants;
}

/** Source files under a path. All of them count: a list written by hand forgets new files. */
function sourceFiles(start) {
  if (start.endsWith(".ts")) return [start];
  return fs
    .readdirSync(path.join(root, start), { recursive: true })
    .map((f) => path.posix.join(start, String(f).replaceAll("\\", "/")))
    .filter((f) => f.endsWith(".ts") && !/^src\/(?:index|types)\.ts$/.test(f))
    .sort();
}

const files = sourceFiles(option("file", "src"));
let mutants = files.flatMap(mutantsOf);
const total = mutants.length;
if (has("count")) {
  for (const file of files) console.log(`${file} ${mutants.filter((m) => m.file === file).length}`);
  console.log(`${total} in all`);
  process.exit(0);
}
if (sample > 0 && sample < total) {
  const { random } = seeded(Number(option("seed", 1)));
  mutants = mutants
    .map((mutant) => ({ mutant, order: random() }))
    .sort((a, b) => a.order - b.order)
    .slice(0, sample)
    .map(({ mutant }) => mutant);
}

const tests = fs
  .readdirSync(path.join(root, "test"), { recursive: true })
  .map((f) => path.posix.join("test", String(f).replaceAll("\\", "/")))
  .filter((f) => f.endsWith(".test.ts") && f !== "test/structure.test.ts") // style, not behaviour
  .sort();
// The quick tests catch most bugs. Only what they miss needs the slow ones, which start other programs
// or read very long commands.
const slowTests = tests.filter((f) => f.endsWith(".slow.test.ts"));
const quickTests = tests.filter((f) => !slowTests.includes(f));
const running = new Set();

/** True when every test passes. Stops at the first failure. An endless loop counts as caught. */
function run(folder, args, seconds) {
  return new Promise((resolve) => {
    const command = ["--max-old-space-size=1024", "--test", "--test-reporter=tap", ...args];
    const child = spawn(process.execPath, command, { cwd: folder, stdio: ["ignore", "pipe", "ignore"] });
    running.add(child);
    const timer = setTimeout(() => child.kill("SIGKILL"), seconds * 1000);
    let failed = false;
    child.stdout.on("data", (chunk) => {
      if (failed || !/^\s*not ok/m.test(String(chunk))) return;
      failed = true;
      child.kill("SIGKILL");
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      running.delete(child);
      resolve(code === 0 && !failed);
    });
  });
}

const nodeMajor = Number(process.versions.node.split(".")[0]);
const ONE_PROCESS = nodeMajor >= 23 ? "--test-isolation=none" : "--experimental-test-isolation=none";
const limits = { quick: 300, slow: 600 }; // seconds, until we know how long the tests need here
async function testsPass(folder) {
  if (!(await run(folder, [ONE_PROCESS, ...quickTests], limits.quick))) return false;
  return has("quick") || run(folder, slowTests, limits.slow);
}

/** Without a bug the tests must pass. The time they need here decides when a bug counts as an endless loop. */
async function measureLimits(folder) {
  const seconds = async (args, limit) => {
    const start = performance.now();
    if (await run(folder, args, limit)) return (performance.now() - start) / 1000;
    throw new Error("The tests fail without any mutation. Fix that first.");
  };
  const enough = (needed) => Math.max(15, 4 * needed); // the other jobs also need the processor
  limits.quick = enough(await seconds([ONE_PROCESS, ...quickTests], limits.quick));
  if (!has("quick")) limits.slow = enough(await seconds(slowTests, limits.slow));
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "scg-mutate-"));
const survivors = [];
let done = 0;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of running) child.kill("SIGKILL"); // one may be in an endless loop
    fs.rmSync(work, { recursive: true, force: true });
    process.exit(130);
  });
}

/** A copy of the project for one job. */
function prepareFolder(id) {
  const folder = path.join(work, String(id));
  for (const item of ["src", "test", "scripts", "package.json", "hooks.json", "plugin.json", "README.md"]) {
    fs.cpSync(path.join(root, item), path.join(folder, item), { recursive: true });
  }
  return folder;
}

async function worker(folder) {
  while (mutants.length > 0) {
    const mutant = mutants.pop();
    const target = path.join(folder, mutant.file);
    const original = fs.readFileSync(target, "utf8");
    fs.writeFileSync(target, mutant.content);
    if (await testsPass(folder)) survivors.push(mutant);
    fs.writeFileSync(target, original);
    done++;
    if (done % 50 === 0) console.error(`${done} done, ${survivors.length} survived`);
  }
}

try {
  const folders = Array.from({ length: jobs }, (_, id) => prepareFolder(id));
  await measureLimits(folders[0]);
  await Promise.all(folders.map(worker));
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
survivors.sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
for (const m of survivors) console.log(`${m.file}:${m.line}  ${m.what}: ${m.before}`);
console.log(
  `\n${done} bugs tried (of ${total} possible): ${done - survivors.length} caught, ${survivors.length} survived.`,
);
const caught = (100 * (done - survivors.length)) / Math.max(done, 1);
if (caught < Number(option("min", 0))) {
  console.log(`That is ${caught.toFixed(1)}%, less than the ${option("min", 0)}% required.`);
  process.exitCode = 1;
}
