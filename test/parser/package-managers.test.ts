import assert from "node:assert/strict";
import test from "node:test";
import { analyze, expectFinding } from "../support/parser.ts";

test("an install behind `npm run` or `poetry run` is refused, a script or tool is not", () => {
  expectFinding("evade", [
    "npm run npm install",
    "poetry run pip install x",
    "pdm run pip install x",
    "yarn workspace web npm install",
    "pnpm run npm install",
  ]);
  assert.match(analyze("poetry run pip install x").evasionReasons[0]!, /Use 'poetry add'/);
  assert.match(analyze("pdm run pip install x").evasionReasons[0]!, /Use 'pdm add'/);
  assert.match(analyze("npm run npm install").evasionReasons[0]!, /behind 'npm run'/);
  expectFinding("none", [
    "npm run x",
    "npm run",
    "npm test npm install",
    "poetry run pytest",
    "yarn dev",
    "pnpm why npm",
  ]);
});
