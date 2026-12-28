// Mutation testing: do the tests fail when the code is wrong?
//
// Each mutant is a copy of the project with one small bug in src/ (a condition that is always true, a
// check that is skipped, a missing name in a list...). The test suite runs against it. If the tests
// still pass, that bug would go unnoticed: the mutant "survived".
//
// Usage: npm run mutate -- [--file src/policy.ts] [--sample 200] [--seed 1] [--jobs 4] [--quick]
// --quick skips the tests that start other programs: faster, with a few more survivors.
// A survivor is not always a missing test: some changes make no difference to the result.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ts from "typescript";

const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const root = path.resolve(import.meta.dirname, "..");
const jobs = Number(flag("jobs", Math.max(1, os.availableParallelism())));
const only = flag("file", "");
const sample = Number(flag("sample", 0));
let seed = Number(flag("seed", 1));
const quick = process.argv.includes("--quick");

/** Every single-bug variant of a file, as text replacements. */
function mutantsOf(file) {
  const text = fs.readFileSync(path.join(root, file), "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const add = (node, replacement, what) => {
    const start = node.getStart(source);
    found.push({ file, start, end: node.getEnd(), replacement, what, line: source.getLineAndCharacterOfPosition(start).line + 1 });
  };
  const visit = (node) => {
    if (ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node) || ts.isImportDeclaration(node)) return;
    if (ts.isIfStatement(node) || ts.isConditionalExpression(node)) {
      const condition = ts.isIfStatement(node) ? node.expression : node.condition;
      add(condition, "true", "condition always true");
      add(condition, "false", "condition always false");
    }
    if (ts.isBinaryExpression(node)) {
      const swap = { "&&": "||", "||": "&&", "===": "!==", "!==": "===", "<": "<=", ">": ">=", "<=": "<", ">=": ">" };
      const operator = node.operatorToken.getText(source);
      if (swap[operator]) add(node.operatorToken, swap[operator], `${operator} becomes ${swap[operator]}`);
    }
    if (ts.isExpressionStatement(node) && (ts.isCallExpression(node.expression) || ts.isBinaryExpression(node.expression))) {
      add(node, ";", "statement removed");
    }
    if (ts.isReturnStatement(node) && node.expression) {
      const kind = node.expression.kind;
      if (kind === ts.SyntaxKind.TrueKeyword) add(node.expression, "false", "returns false");
      if (kind === ts.SyntaxKind.FalseKeyword) add(node.expression, "true", "returns true");
    }
    // One name less in a list: set("npm npx ...")
    if (ts.isCallExpression(node) && node.expression.getText(source) === "set" && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      const words = node.arguments[0].text.split(/\s+/).filter(Boolean);
      for (const word of words) {
        add(node.arguments[0], JSON.stringify(words.filter((w) => w !== word).join(" ")), `'${word}' missing from the list`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found.map((m) => ({ ...m, before: text.slice(m.start, m.end).replace(/\s+/g, " ").slice(0, 110), content: text.slice(0, m.start) + m.replacement + text.slice(m.end) }));
}

const files = only ? [only] : ["parser", "lexer", "protected", "tools", "policy", "harnesses", "installer", "cli"].map((f) => `src/${f}.ts`);
let mutants = files.flatMap(mutantsOf);
const total = mutants.length;
if (process.argv.includes("--count")) {
  for (const f of files) console.log(f, mutants.filter((m) => m.file === f).length);
  process.exit(0);
}
if (sample > 0 && sample < total) {
  const random = () => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff);
  mutants = mutants.map((m) => [random(), m]).sort((a, b) => a[0] - b[0]).slice(0, sample).map(([, m]) => m);
}

const tests = fs.readdirSync(path.join(root, "test")).filter((f) => f.endsWith(".test.ts")).map((f) => `test/${f}`);
/** True when every test passes. Stops at the first failure. An endless loop counts as caught. */
const running = new Set();
const run = (dir, args, seconds) =>
  new Promise((resolve) => {
    const child = spawn(process.execPath, ["--max-old-space-size=1024", "--test", "--test-reporter=tap", ...args, ...tests], { cwd: dir, stdio: ["ignore", "pipe", "ignore"] });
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
// The quick tests catch most bugs. Only what they miss needs the slow ones, which start other programs.
const isolation = Number(process.versions.node.split(".")[0]) >= 23 ? "--test-isolation=none" : "--experimental-test-isolation=none";
const runTests = async (dir) => (await run(dir, [isolation, "--test-skip-pattern=/CLI|hostile input|safe mode is installed|payloads/"], 10)) && (quick || run(dir, [], 60));

const work = fs.mkdtempSync(path.join(os.tmpdir(), "scg-mutate-"));
const survivors = [];
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    for (const child of running) child.kill("SIGKILL"); // one may be in an endless loop
    fs.rmSync(work, { recursive: true, force: true });
    process.exit(130);
  });
}
let done = 0;
async function worker(id) {
  const dir = path.join(work, String(id));
  for (const item of ["src", "test", "scripts", "package.json", "hooks.json", "plugin.json", "README.md"]) {
    if (fs.existsSync(path.join(root, item))) fs.cpSync(path.join(root, item), path.join(dir, item), { recursive: true });
  }
  if (id === 0 && !(await runTests(dir))) throw new Error("The tests fail without any mutation. Fix that first.");
  while (mutants.length > 0) {
    const mutant = mutants.pop();
    const target = path.join(dir, mutant.file);
    const original = fs.readFileSync(target, "utf8");
    fs.writeFileSync(target, mutant.content);
    if (await runTests(dir)) survivors.push(mutant);
    fs.writeFileSync(target, original);
    if (++done % 50 === 0) console.error(`${done} done, ${survivors.length} survived`);
  }
}

try {
  await Promise.all(Array.from({ length: jobs }, (_, id) => worker(id)));
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
survivors.sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start);
for (const m of survivors) console.log(`${m.file}:${m.line}  ${m.what}: ${m.before}`);
console.log(`\n${done} bugs tried (of ${total} possible): ${done - survivors.length} caught, ${survivors.length} survived.`);
