import assert from "node:assert/strict";
import test from "node:test";
import { findNonRegistrySource, hasPlainArguments } from "../../src/tools.ts";
import { words } from "../support/lists.ts";

/** Plain installs: Safe Chain can check all of them, so they may run without anyone looking. */

test("exactly these installs count as plain", () => {
  const yes: Record<string, string> = {
    npm: "install|i x|add x|ci|clean-install|install --omit=dev|update|up x|upgrade x|dedupe|install @s/x@^1.2.3|install x@latest y@~2",
    pnpm: "install|i|add x|add -w x|update|up x|dedupe",
    yarn: "install|add x|up x|upgrade x|dedupe",
    bun: "install|i x|add x|update",
    pip: "install x|download x|install x==1.0|install x[a,b]>=1,<2|install -r requirements.txt|install --requirement req/dev.txt|install -r constraints.in",
    pip3: "install x|download x",
    uv: "add x|sync|lock|pip install x|pip sync requirements.txt|sync --frozen",
    poetry: "install|add x|update|lock|sync|install --no-root",
    pdm: "install|add x|update|sync|lock",
  };
  for (const [tool, lines] of Object.entries(yes))
    assert.deepEqual(
      lines.split("|").filter((l) => !hasPlainArguments(tool, l.split(" "))),
      [],
      tool,
    );
  assert.equal(hasPlainArguments("yarn", []), true);

  const no: Record<string, string> = {
    npm: "test|exec x|create x|install ./x|install ../x|install /x|install x/y|install x.tgz|install x.tar|install x.gz|install https://h/x|install git+ssh://h/x|install file:x|install --prefix /x|install --brand-new x|-D install x|install x@npm:y|install x@file:y|install -- x|install",
    pip: "install -r https://h/r.txt|install -r ../r.txt|install -r /etc/r.txt|install -r r.sh|install -r|install x.whl|install x.zip|install x.tar.gz|install x.bz2|install .|install -e .|install x@git+https://h|install requirements.txt/|install ./r.txt|wheel x|list",
    uv: "pip list|pip uninstall x|pip|run x|tool install x|venv|pip sync ../r.txt|add ./x",
    npx: "x",
    rush: "install",
    cargo: "install x",
  };
  no.npm = no.npm!.replace(/\|install$/, "");
  for (const [tool, lines] of Object.entries(no))
    assert.deepEqual(
      lines.split("|").filter((l) => hasPlainArguments(tool, l.split(" "))),
      [],
      tool,
    );
  for (const tool of ["npm", "pnpm", "bun", "pip", "uv", "poetry", "pdm"])
    assert.equal(hasPlainArguments(tool, []), false, tool);
  assert.equal(hasPlainArguments("npm", ["install", "-r"]), true); // only Python tools read a file after -r
});

test("options that a plain install may have, for each family of tools", () => {
  const options = words(`-D -E -O -P -S -B -r -q -v -U -y --save --save-dev --save-exact --save-optional
    --save-peer --save-prod --no-save --dev --peer --optional --exact --tilde --global --force --production
    --prod --frozen-lockfile --no-frozen-lockfile --immutable --frozen --locked --prefer-offline --offline
    --ignore-scripts --legacy-peer-deps --no-audit --no-fund --no-progress --silent --quiet --verbose
    --workspace-root --recursive --omit=dev --omit=optional --omit=peer --include=dev --include=optional
    --include=peer --upgrade --user --pre --no-cache-dir --no-deps --break-system-packages --all-extras
    --no-dev --no-interaction --no-root --without=docs --with=docs,test --extra=pg --group=dev`);
  const refused = (tool: string, list: string[]): string[] =>
    list.filter((option) => !hasPlainArguments(tool, ["install", option, "x"]));
  assert.deepEqual(refused("npm", [...options, "-g", "-f", "-w", "-W"]), []);
  // For Python tools `-r` needs a file, and these four take a value
  assert.deepEqual(refused("pip", [...options, "-g", "-f", "-w", "-W"]), ["-r", "-g", "-f", "-w", "-W"]);
  const unknown = ["--omit=all", "--with=a/b", "--extra=a,b", "--with", "--registry", "-X"];
  assert.deepEqual(refused("npm", unknown), unknown);
});

test("a file is only a list of packages where the tool reads it as one", () => {
  const isPlain = (line: string): boolean => {
    const [tool = "", ...args] = line.split(" ");
    return hasPlainArguments(tool, args);
  };
  for (const line of [
    "pip install sync docs/a.txt",
    "uv add sync docs/a.txt",
    "uv pip install sync docs/a.txt",
  ])
    assert.equal(isPlain(line), false, line);
  for (const line of ["uv pip sync docs/a.txt", "pip install sync", "pip install -r docs/a.txt sync"])
    assert.equal(isPlain(line), true, line);
});

test("packages that do not come from a registry are found", () => {
  const found =
    words(`https://h/x.tgz http://h/x git+https://h/x git://h/x ssh://h/x file:../x x@https://h/x.tgz x@git+ssh://h/x github:u/r gitlab:u/r
    bitbucket:u/r gist:123 git@h:u/r user/repo user/repo#main`);
  assert.deepEqual(
    found.filter((a) => findNonRegistrySource(["install", a]) !== a),
    [],
  );
  const fine = words(
    "x @s/x @s/x@1.0 x@^1 requirements/dev.txt req/base.in cfg/a.toml cfg/a.json --prefix=https://h/x -Dgithub:u/r ./x",
  );
  assert.deepEqual(
    fine.filter((a) => findNonRegistrySource(["install", a]) !== null),
    [],
  );
});
