import assert from "node:assert/strict";
import test from "node:test";
import { findNodeEntryPoint, findPythonTarget } from "../../src/parser/interpreters.ts";
import { WorkBudget } from "../../src/parser/work-budget.ts";
import { expectFinding } from "../support/parser.ts";

/** Package managers that are started through Python or Node. */

test("the module or script of Python, and the package manager behind Node, are recognized", () => {
  const python = (args: string): unknown => findPythonTarget(args.split(" ").filter(Boolean));
  assert.deepEqual(python("-W ignore -Im pip install x"), { module: "pip", args: ["install", "x"] });
  assert.deepEqual(python("-mpip install"), { module: "pip", args: ["install"] });
  assert.deepEqual(python("-m"), { module: "", args: [] });
  assert.deepEqual(python("-u x.py -m pip"), { script: "x.py", args: ["-m", "pip"] });
  assert.equal(python("-c x -m pip"), null);
  assert.equal(python("-V"), null);
  assert.equal(python(""), null);

  const node = (args: string): string | undefined =>
    findNodeEntryPoint(args.split(" "), new WorkBudget())?.tool;
  assert.equal(node("/x/npm-cli.js i"), "npm");
  assert.equal(node("-r a --x /x/yarn.js"), "yarn");
  assert.equal(node("/x/corepack.js"), "npm");
  assert.equal(node("/x/npm test"), undefined);
  assert.equal(node("a.js /x/npm i"), undefined);
  assert.equal(node("npm i"), undefined);
});

test("an install through Python or Node is found, also in inline code", () => {
  expectFinding("install", [
    "python -W ignore -m pip install x",
    "python -X dev -m pip install x",
    "python -Im pip install x",
    "python -mpip install x",
    "python -u -m pip install x",
    "python3.12 -m pip install x",
    "py -m pip install x",
    "python --check-hash-based-pycs always -m pip install x",
    "python3 -m pipx run x",
  ]);
  expectFinding("bypass", [
    "python -m pip.__main__ install x",
    "python /usr/bin/pip install x",
    "python -u /usr/bin/pip3 install x",
    "/usr/bin/python -m pip install x",
    "\\python -m pip install x",
  ]);
  expectFinding("none", [
    "python -m pytest",
    "python -m pip list",
    "python -m pip",
    "python -m",
    "python -m http.server",
    "python -c 'x' -m pip install x",
    "python x.py -m pip install x",
    "python pip install x",
    "python /usr/bin/pip list",
    "python -W ignore x.py",
    "python",
  ]);
  expectFinding("evade", [
    "node npm i x",
    "node x.js /x/npm i x",
    "python -c 'import os; os.system(\"npm install x\")'",
    "python -Ic 'os.system(\"pip install x\")'",
    "python <<E\nos.system('npm install x')\nE",
    "node -e 'exec(\"npm i x\")'",
    "node -pe 'exec(\"npm i x\")'",
    "node --eval='exec(\"npm i x\")'",
    "node --print 'exec(\"npm i x\")'",
    "perl -e 'system(\"npm i x\")'",
    "ruby -e 'system(\"npm i x\")'",
    "php -r 'system(\"npm i x\");'",
    "lua -e 'os.execute(\"npm i x\")'",
    'deno eval \'run(["npm", "install"])\'',
    'bun -e \'run(["npm", "-g", "install"])\'',
    "osascript -e 'do shell script \"npm i x\"'",
  ]);
  expectFinding("bypass", [
    "node /x/npm-cli.js i x",
    "node npm-cli.js i x",
    "node /x/npx-cli.js x",
    "node /x/npm i x",
    "node /x/pnpm.cjs add x",
    "node /x/yarn.js add x",
    "node /x/yarnpkg add x",
    "node .yarn/releases/yarn-4.0.0.cjs add x",
    "node /x/corepack.js x",
    "node --no-warnings /x/npm i x",
    "node -r a /x/npm i x",
    "node --require a /x/npm i x",
    "node --import a /x/npm i x",
    "node --loader a /x/npm i x",
    "node -C a /x/npm i x",
    "node --env-file a /x/npm i x",
    "nodejs /x/npm i x",
  ]);
  expectFinding("none", [
    "node x.js",
    "node /x/npm test",
    "node -e 'console.log(1)'",
    "node -e",
    "node -e 'console.log(\"npm\")'",
    "node",
  ]);
});
