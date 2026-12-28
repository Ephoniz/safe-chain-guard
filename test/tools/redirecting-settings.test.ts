import assert from "node:assert/strict";
import test from "node:test";
import { changesRegistryConfig, isUnsafeInstallVariable } from "../../src/tools.ts";
import { words } from "../support/lists.ts";

/** Variables and `config` commands that make later installs fetch their packages from somewhere else. */

test("variables that redirect an install, or run code in it, are found", () => {
  const variables =
    words(`npm_config_registry NPM_CONFIG_PROXY npm_config_https_proxy npm-config-registry NPM_CONFIG_USERCONFIG NPM_CONFIG_GLOBALCONFIG NPM_CONFIG_SCRIPT_SHELL
    NPM_CONFIG_NODE_OPTIONS NPM_CONFIG_CAFILE NPM_CONFIG_STRICT_SSL NPM_CONFIG_GIT_X_GIT PIP_INDEX_URL PIP_EXTRA_INDEX_URL PIP_FIND_LINKS PIP_CONFIG_FILE PIP_PROXY
    PIP_TRUSTED_HOST PIP_CERT PIP_PYTHON UV_INDEX UV_INDEX_URL UV_DEFAULT_INDEX UV_EXTRA_INDEX_URL UV_FIND_LINKS UV_CONFIG_FILE UV_INSECURE_HOST YARN_NPM_REGISTRY_SERVER
    YARN_HTTP_PROXY YARN_YARN_PATH YARN_RC_FILENAME BUN_CONFIG_REGISTRY COREPACK_NPM_REGISTRY PDM_PYPI_URL POETRY_REPOSITORIES_X_URL HTTP_PROXY https_proxy ALL_PROXY NO_PROXY
    SAFE_CHAIN_LOGGING AIKIDO_X LD_PRELOAD DYLD_INSERT_LIBRARIES NODE_EXTRA_CA_CERTS NODE_PATH SSL_CERT_FILE SSL_CERT_DIR REQUESTS_CA_BUNDLE BASH_ENV ENV ZDOTDIR PYTHONPATH
    PYTHONHOME PYTHONSTARTUP GIT_SSH GIT_SSH_COMMAND PKG_EXECPATH`);
  assert.deepEqual(
    variables.filter((v) => !isUnsafeInstallVariable(v, "x")),
    [],
  );
  assert.deepEqual(
    words("CI NODE_ENV FOO NPM_CONFIG_LOGLEVEL PIP_NO_CACHE_DIR UV_CACHE_DIR YARN_CACHE_FOLDER").filter((v) =>
      isUnsafeInstallVariable(v, "x"),
    ),
    [],
  );
  assert.equal(isUnsafeInstallVariable("NODE_OPTIONS", "--max-old-space-size=8192 --no-warnings"), false);
  assert.equal(isUnsafeInstallVariable("NODE_OPTIONS", "--max-old-space-size=8192 --require ./x.js"), true);
});

test("commands that change where later installs come from are found", () => {
  const changes = (tool: string, line: string): boolean => changesRegistryConfig(tool, line.split(" "));
  const bad: Record<string, string> = {
    npm: "config set registry x|c set registry x|set registry x|config delete registry|config rm proxy|config set https-proxy x|config set strict-ssl false|config set cafile x|config set ca x|config set script-shell x|config set node-options x|config set userconfig x|config set //h/:_authToken=x|config set @s:registry=x|config edit|config --global set registry x|CONFIG SET registry x",
    yarn: "config set npmRegistryServer x|config set yarnPath x|config set unsafeHttpWhitelist x|config unset npmRegistryServer|config import registry",
    pip: "config set global.index-url x|config set global.trusted-host x|config set global.find-links x|config edit",
    poetry: "source add x y|config repositories.x y|config http-basic.pypi u p",
    pdm: "config pypi.url x",
  };
  for (const [tool, lines] of Object.entries(bad))
    assert.deepEqual(
      lines.split("|").filter((l) => !changes(tool, l)),
      [],
      tool,
    );
  const fine: Record<string, string> = {
    npm: "config get registry|config list|config set fund false|set fund false|run set registry|test registry|get registry|source add registry",
    yarn: "config get npmRegistryServer|set registry x|config set cacheFolder x",
    pip: "config list|config get global.index-url|install registry",
    poetry: "source show registry|config virtualenvs.create false|add source",
    pdm: "config venv.in_project true",
  };
  for (const [tool, lines] of Object.entries(fine))
    assert.deepEqual(
      lines.split("|").filter((l) => changes(tool, l)),
      [],
      tool,
    );
});
