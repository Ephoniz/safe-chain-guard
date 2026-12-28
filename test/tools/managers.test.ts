import assert from "node:assert/strict";
import test from "node:test";
import { DIRECT_EXEC_TOOLS, MANAGERS } from "../../src/tools/managers.ts";

test("the lists of a package manager do not contradict each other", () => {
  for (const [tool, manager] of MANAGERS) {
    const { installs, harmless, installsWith, valueOptions, switches, plainInstalls } = manager;
    const both = (a: Iterable<string>, b?: { has(name: string): boolean }): string[] =>
      [...a].filter((name) => b?.has(name));
    assert.deepEqual(both(installs, harmless), [], `${tool}: installs and harmless`);
    assert.deepEqual(both(valueOptions, switches), [], `${tool}: options with and without a value`);
    const unknown = [...(plainInstalls ?? [])].filter(
      (name) => !installs.has(name) && !installsWith?.has(name),
    );
    assert.deepEqual(unknown, [], `${tool}: a plain install must be an install`);
    assert.equal(DIRECT_EXEC_TOOLS.has(tool), false, tool);
  }
});
