import type {
  BypassKind,
  CommandAnalysis,
  PackageInvocation,
  ParsedSegment,
} from "./types.ts";

const MAX_NESTING_DEPTH = 3;

/** Package managers covered by Aikido Safe Chain shims. */
const DIRECT_EXEC_TOOLS = new Set([
  "npx",
  "pnpx",
  "bunx",
  "uvx",
  "pipx",
  "rushx",
]);

const SUBCOMMAND_TOOLS: Record<string, ReadonlySet<string>> = {
  npm: new Set([
    "install",
    "i",
    "in",
    "ins",
    "inst",
    "insta",
    "instal",
    "isnt",
    "isnta",
    "isntal",
    "isntall",
    "add",
    "ci",
    "clean-install",
    "ic",
    "update",
    "up",
    "upgrade",
    "udpate",
    "create",
    "init",
    "exec",
    "x",
    "rebuild",
    "rb",
    "link",
    "ln",
    "dlx",
    "install-ci-test",
    "cit",
    "install-test",
    "it",
    "pack",
    "dedupe",
    "ddp",
    "cache",
    "pkg",
  ]),
  pnpm: new Set([
    "install",
    "i",
    "add",
    "update",
    "up",
    "upgrade",
    "dlx",
    "create",
    "exec",
    "init",
    "rebuild",
    "rb",
    "link",
    "ln",
    "fetch",
    "patch",
    "dedupe",
    "import",
    "env",
  ]),
  yarn: new Set([
    "install",
    "add",
    "up",
    "upgrade",
    "upgrade-interactive",
    "dlx",
    "create",
    "init",
    "global",
    "link",
    "patch",
    "dedupe",
    "rebuild",
  ]),
  bun: new Set([
    "install",
    "i",
    "add",
    "a",
    "update",
    "upgrade",
    "x",
    "create",
    "init",
    "link",
    "pm",
  ]),
  rush: new Set(["install", "update", "add"]),
  pip: new Set(["install", "download", "wheel"]),
  pip3: new Set(["install", "download", "wheel"]),
  uv: new Set(["pip", "add", "sync", "run", "tool", "x", "lock", "venv"]),
  poetry: new Set(["install", "add", "update", "lock", "self"]),
  pdm: new Set(["install", "add", "update", "sync", "self"]),
};

const ALL_PACKAGE_MANAGERS = new Set([
  ...DIRECT_EXEC_TOOLS,
  ...Object.keys(SUBCOMMAND_TOOLS),
]);

const PYTHON_MODULE_MANAGERS = new Set(["pip", "pip3", "pipx", "uv", "poetry", "pdm"]);

const SHELL_WRAPPERS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ash",
  "cmd",
  "cmd.exe",
  "powershell",
  "powershell.exe",
  "pwsh",
  "pwsh.exe",
]);

const EVAL_WRAPPERS = new Set(["eval", "iex", "invoke-expression"]);

/** Unmodeled execution wrappers that can hide package manager invocations. */
const EVASIVE_EXEC_WRAPPERS = new Set([
  "timeout",
  "xargs",
  "exec",
  "start-process",
  "saps",
  "start",
  "invoke-command",
  "icm",
  "call",
]);

/** Pure directory-change commands allowed alongside package installs in compound pure commands. */
const SAFE_NAV_COMMANDS = new Set(["cd", "set-location", "sl", "pushd", "push-location"]);

const TRANSPARENT_PREFIXES = new Set([
  "env",
  "nohup",
  "time",
  "nice",
  "ionice",
  "stdbuf",
  "corepack",
]);

/** Global flags that consume the following argument before the subcommand token. */
const FLAGS_WITH_VALUE = new Set([
  "-c",
  "-f",
  "-p",
  "-w",
  "--prefix",
  "--cwd",
  "--dir",
  "--directory",
  "--project",
  "--filter",
  "--workspace",
  "--registry",
  "--cache",
  "--cache-dir",
  "--cache-folder",
  "--modules-folder",
  "--config",
  "--config-file",
  "--userconfig",
  "--globalconfig",
  "--env-file",
  "--loglevel",
  "--python",
  "--venv",
  "--log",
  "--proxy",
  "--cert",
  "--timeout",
  "--retries",
  "--trusted-host",
  "--exists-action",
]);

const PM_KEYWORD_REGEX =
  /\b(npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*(?:\.\d+)*|pipx|uv|uvx|poetry|pdm|rush|rushx|npm-cli\.js)\b/i;

const OBFUSCATED_PM_REGEX =
  /(?:^|[\s;&|("'`])(?:n[\\`^]p[\\`^]?m|np[\\`^]m|n[\\`^]px|p[\\`^]i[\\`^]?p|pi[\\`^]p|p[\\`^]npm|y[\\`^]arn|b[\\`^]un|u[\\`^]v|po[\\`^]etry|pd[\\`^]m)(?:[\s"']|$)/i;

const FUNCTION_SHADOW_REGEX =
  /(?:^|[;\n&|]\s*)(?:function\s+)?(npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm)\s*(?:\(\s*\))?\s*\{/i;

const ENCODED_PS_REGEX =
  /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;|&]*\s-(?:encodedcommand|enc|ec|e)\s+[A-Za-z0-9+/=]{8,}/i;

const PIPE_TO_SHELL_REGEX =
  /\|\s*(?:\/[^\s]*\/)?(?:sh|bash|zsh|dash|ash|powershell|pwsh|cmd|iex|invoke-expression)(?:\.exe)?(?:\s|$)/i;

/**
 * Splits a shell command line into segments on unquoted control operators
 * (`&&`, `||`, `;`, `|`, `&`, newlines, subshell parens) and tokenizes each
 * segment while respecting single quotes, double quotes, and escapes.
 */
export function splitAndTokenize(command: string): Array<{ raw: string; tokens: string[] }> {
  const results: Array<{ raw: string; tokens: string[] }> = [];
  let tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let segStart = 0;
  let quote: "'" | '"' | null = null;

  const pushToken = (): void => {
    if (hasToken || current.length > 0) {
      tokens.push(current);
      current = "";
      hasToken = false;
    }
  };

  const pushSegment = (endIndex: number): void => {
    pushToken();
    const raw = command.slice(segStart, endIndex).trim();
    if (tokens.length > 0) {
      results.push({ raw, tokens });
    }
    tokens = [];
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!;
    const next = command[i + 1];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (quote === '"') {
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\" && (next === '"' || next === "\\")) {
        current += next;
        i++;
      } else if (ch === "`" && next !== undefined) {
        current += next;
        i++;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    // Unquoted mode
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }

    // PowerShell call operator `&` at the start of a segment
    if (ch === "&" && next !== "&" && tokens.length === 0 && current.length === 0) {
      current = "&";
      hasToken = true;
      pushToken();
      continue;
    }

    // Control operators
    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      pushSegment(i);
      i++;
      segStart = i + 1;
      continue;
    }

    if (ch === ";" || ch === "|" || ch === "\n" || ch === "\r") {
      pushSegment(i);
      segStart = i + 1;
      continue;
    }

    // Subshell / grouping delimiters: `(npm install foo)` or `$(npm install foo)`
    if (ch === "$" && next === "(") {
      pushSegment(i);
      i++;
      segStart = i + 1;
      continue;
    }

    if (ch === "(" || ch === ")") {
      pushSegment(i);
      segStart = i + 1;
      continue;
    }

    if (ch === "&" && next !== "&") {
      pushSegment(i);
      segStart = i + 1;
      continue;
    }

    if (ch === " " || ch === "\t") {
      pushToken();
      continue;
    }

    if (ch === "\\" && next === " " && !current.includes(":") && !current.includes("\\")) {
      current += " ";
      i++;
      hasToken = true;
      continue;
    }

    current += ch;
    hasToken = true;
  }

  pushSegment(command.length);
  return results;
}

/**
 * Extract normalized lowercase executable name:
 * - Strips path prefixes and Windows executable extensions (.cmd, .exe, .ps1, .bat)
 * - Strips `@version` suffixes (e.g. `pnpm@9` -> `pnpm`)
 * - Normalizes versioned pip binaries (`pip3.12` -> `pip3`)
 */
export function normalizeExecutableName(rawToken: string): string {
  const cleaned = rawToken.replace(/^\\+/, "");
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  let base = (lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned).toLowerCase();
  base = base.replace(/\.(cmd|exe|ps1|bat|sh|cjs|mjs|js)$/i, "");
  base = base.replace(/@[0-9a-z._-]+$/i, "");
  if (/^pip\d+\.\d+$/i.test(base) || /^pip\d+$/i.test(base)) {
    return base === "pip" ? "pip" : "pip3";
  }
  return base;
}

function isPythonBinary(base: string): boolean {
  return /^(?:python\d*(?:\.\d+)*|py(?:\d+(?:\.\d+)*)?)$/.test(base);
}

function isNodeBinary(base: string): boolean {
  return base === "node" || base === "nodejs";
}

function isSafeChainOwnedPath(rawToken: string): boolean {
  const normalized = rawToken.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("/.safe-chain/") || normalized.startsWith(".safe-chain/");
}

function hasExplicitPathPrefix(rawToken: string): boolean {
  const cleaned = rawToken.replace(/^\\+/, "");
  return cleaned.includes("/") || cleaned.includes("\\") || /^[a-zA-Z]:/.test(cleaned);
}

function isEnvAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

/**
 * Inverted-default scanner for unmodeled/evasive shell constructs (H1).
 * Only triggers when the raw command contains a package-manager keyword (or
 * obfuscated form / encoded PowerShell), keeping normal non-PM commands
 * completely free of false positives.
 */
function detectEvasiveConstructs(rawCommand: string): string[] {
  const reasons: string[] = [];

  // Always block opaque PowerShell -EncodedCommand (cannot inspect what it runs)
  if (ENCODED_PS_REGEX.test(rawCommand)) {
    reasons.push("Encoded PowerShell command (-EncodedCommand) prevents Safe Chain inspection.");
  }

  // Obfuscated mid-word escapes: n\pm, n`pm, n^pm, p\ip, etc.
  if (OBFUSCATED_PM_REGEX.test(rawCommand)) {
    reasons.push("Obfuscated package manager token (mid-word escape \\, `, or ^) detected.");
  }

  // Function shadowing: `npm() { /usr/bin/npm "$@"; }` or `function npm { ... }`
  if (FUNCTION_SHADOW_REGEX.test(rawCommand)) {
    reasons.push("Shell function redefinition for a package manager can shadow Safe Chain shims.");
  }

  const mentionsPm = PM_KEYWORD_REGEX.test(rawCommand);
  if (!mentionsPm) {
    return reasons;
  }

  // Command substitution inside double quotes: `echo "$(npm install evil)"` or backticks
  if (/"[^"]*\$\([^)]*(?:npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm)/i.test(rawCommand)) {
    reasons.push("Command substitution $(...) inside double quotes invokes a package manager.");
  }
  if (/`[^`]*(?:npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm)/i.test(rawCommand)) {
    reasons.push("Backtick command substitution invokes a package manager.");
  }

  // PowerShell double-quote differential: `\"` is NOT an escape in PowerShell (`echo "a\"; npm i evil; echo "b"`)
  if (/"[^"]*\\"\s*[;&|][^"]*(?:npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm)/i.test(rawCommand)) {
    reasons.push("Ambiguous \\\" quote escaping next to a package manager command (PowerShell/Bash quoting differential).");
  }

  // Piping a string containing a package manager into a shell (`echo 'npm i evil' | bash`)
  if (PIPE_TO_SHELL_REGEX.test(rawCommand)) {
    reasons.push("Piping command text containing a package manager directly into a shell interpreter.");
  }

  // PowerShell `$env:PATH = ...` override in the same command
  if (/\$env:path\s*=/i.test(rawCommand)) {
    reasons.push("Inline $env:PATH modification in a package manager command can override Safe Chain shims.");
  }

  // POSIX `PATH=...` assignment in the same command
  if (/(?:^|[\s;&|])(?:export\s+)?PATH\s*=/i.test(rawCommand)) {
    reasons.push("Inline PATH override in a package manager command can defeat Safe Chain shims.");
  }

  // Variable indirection in command position (`p=npm; $p install` or `$p='npm'; & $p install`)
  if (/(?:^|[;\n&|]\s*)(?:&\s*)?\$[A-Za-z_{][A-Za-z0-9_}]*\s+(?:install|i|add|ci|dlx|exec|pip|run|sync|update|upgrade)\b/i.test(rawCommand)) {
    reasons.push("Variable indirection in command position ($var install) cannot be safely verified.");
  }

  return reasons;
}

function unwrapPrefixTokens(tokens: string[]): {
  envAssignments: string[];
  executable: string;
  args: string[];
  aliasEscaped: boolean;
  viaSafeChainWrapper: boolean;
  usedSudo: boolean;
} {
  const envAssignments: string[] = [];
  let idx = 0;
  let aliasEscaped = false;
  let viaSafeChainWrapper = false;
  let usedSudo = false;

  if (tokens[idx] === "&" || tokens[idx] === ".") {
    idx++;
  }

  while (idx < tokens.length) {
    const tok = tokens[idx]!;
    if (isEnvAssignment(tok)) {
      envAssignments.push(tok);
      idx++;
      continue;
    }

    const base = normalizeExecutableName(tok);

    if (base === "sudo") {
      usedSudo = true;
      idx++;
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        const flag = tokens[idx]!;
        idx++;
        if (flag === "-u" || flag === "-g") {
          idx++;
        }
      }
      continue;
    }

    if (base === "safe-chain") {
      let lookahead = idx + 1;
      while (lookahead < tokens.length && tokens[lookahead]!.startsWith("-")) {
        const flag = tokens[lookahead]!;
        lookahead++;
        if (
          !flag.includes("=") &&
          lookahead < tokens.length &&
          !ALL_PACKAGE_MANAGERS.has(normalizeExecutableName(tokens[lookahead]!)) &&
          !isPythonBinary(normalizeExecutableName(tokens[lookahead]!))
        ) {
          lookahead++;
        }
      }
      const wrappedBase = tokens[lookahead] ? normalizeExecutableName(tokens[lookahead]!) : "";
      if (ALL_PACKAGE_MANAGERS.has(wrappedBase) || isPythonBinary(wrappedBase)) {
        viaSafeChainWrapper = true;
        idx = lookahead;
        continue;
      }
      break;
    }

    if (base === "command") {
      aliasEscaped = true;
      idx++;
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        idx++;
      }
      continue;
    }

    if (TRANSPARENT_PREFIXES.has(base)) {
      idx++;
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        const flag = tokens[idx]!;
        idx++;
        if (base === "env" && (flag === "-u" || flag === "-C")) {
          idx++;
        }
      }
      continue;
    }

    break;
  }

  const executable = tokens[idx] ?? "";
  if (executable.startsWith("\\") && !executable.startsWith("\\\\")) {
    aliasEscaped = true;
  }
  const args = tokens.slice(idx + 1);
  return { envAssignments, executable, args, aliasEscaped, viaSafeChainWrapper, usedSudo };
}

/** Extract inner command string from `sh -c "..."`, `powershell -Command "..."`, `cmd /c"..."`, `iex "..."`. */
function extractNestedShellCommand(executable: string, args: string[]): string | null {
  const base = normalizeExecutableName(executable);

  if (EVAL_WRAPPERS.has(base)) {
    const nonFlags = args.filter((a) => !a.startsWith("-"));
    return nonFlags.length > 0 ? nonFlags.join(" ") : null;
  }

  if (!SHELL_WRAPPERS.has(base)) {
    return null;
  }

  for (let i = 0; i < args.length; i++) {
    const rawArg = args[i]!;
    const arg = rawArg.toLowerCase();

    // Handle `cmd /c"npm install evil"` (no space between /c and command!)
    if ((base === "cmd" || base === "cmd.exe") && arg.startsWith("/c") && rawArg.length > 2) {
      const rest = [rawArg.slice(2), ...args.slice(i + 1)];
      return rest.join(" ");
    }

    if (
      arg === "-c" ||
      arg === "/c" ||
      arg === "-command" ||
      arg === "-cmd" ||
      arg === "--command" ||
      (arg.startsWith("-") &&
        !arg.startsWith("--") &&
        arg.includes("c") &&
        (base === "sh" || base === "bash" || base === "zsh"))
    ) {
      const rest = args.slice(i + 1);
      if (rest.length === 0) return null;
      return rest.length === 1 ? rest[0]! : rest.join(" ");
    }
  }

  return null;
}

function firstNonFlagToken(args: string[]): { token: string; index: number } | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      return args[i + 1] ? { token: args[i + 1]!.toLowerCase(), index: i + 1 } : null;
    }
    if (arg.startsWith("-")) {
      const lowerFlag = arg.toLowerCase();
      if (!lowerFlag.includes("=") && FLAGS_WITH_VALUE.has(lowerFlag)) {
        i++;
      }
      continue;
    }
    return { token: arg.toLowerCase(), index: i };
  }
  return null;
}

function isHelpOrVersionOnly(args: string[]): boolean {
  return (
    args.length > 0 &&
    args.every((a) => a === "-v" || a === "-V" || a === "--version" || a === "-h" || a === "--help")
  );
}

function detectSubcommand(tool: string, args: string[]): string | null {
  if (isHelpOrVersionOnly(args)) {
    return null;
  }

  if (DIRECT_EXEC_TOOLS.has(tool)) {
    return "exec";
  }

  const allowed = SUBCOMMAND_TOOLS[tool];
  if (!allowed) {
    return null;
  }

  const first = firstNonFlagToken(args);
  if (!first) {
    if (tool === "yarn") {
      return "install";
    }
    return null;
  }

  const sub = first.token;

  if (sub === "init" && (tool === "npm" || tool === "pnpm" || tool === "yarn" || tool === "bun")) {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next ? "init" : null;
  }

  if (tool === "npm" && sub === "audit") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next?.token === "fix" ? "audit fix" : null;
  }

  if (tool === "npm" && sub === "cache") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next?.token === "add" ? "cache add" : null;
  }

  if (tool === "npm" && sub === "pkg") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    if (next?.token === "set" && args.slice(first.index + 2).some((a) => a.toLowerCase().includes("scripts."))) {
      return "pkg set scripts";
    }
    return null;
  }

  if (tool === "pnpm" && sub === "env") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next?.token === "use" || next?.token === "add" ? `env ${next.token}` : null;
  }

  if (tool === "uv" && (sub === "pip" || sub === "tool")) {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    if (sub === "pip" && next && (next.token === "install" || next.token === "sync" || next.token === "compile")) {
      return `pip ${next.token}`;
    }
    if (sub === "tool" && next && (next.token === "install" || next.token === "run" || next.token === "upgrade")) {
      return `tool ${next.token}`;
    }
    return null;
  }

  if (tool === "bun" && sub === "pm") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next && (next.token === "migrate" || next.token === "trust") ? `pm ${next.token}` : null;
  }

  if (tool === "yarn" && sub === "global") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next && (next.token === "add" || next.token === "upgrade") ? `global ${next.token}` : null;
  }

  return allowed.has(sub) ? sub : null;
}

function detectSafeChainTampering(
  rawSegment: string,
  executable: string,
  args: string[],
  envAssignments: string[],
): string | null {
  const base = normalizeExecutableName(executable);
  const lowerRaw = rawSegment.toLowerCase();

  // Direct `safe-chain uninstall` / `teardown`
  if (base === "safe-chain") {
    const first = firstNonFlagToken(args);
    if (first && (first.token === "uninstall" || first.token === "remove" || first.token === "teardown")) {
      return `Attempted to disable Aikido Safe Chain via '${rawSegment}'.`;
    }
  }

  // Self-protection: `safe-chain-guard uninstall` or `node .../cli.ts uninstall`
  if (
    (base === "safe-chain-guard" || (isNodeBinary(base) && lowerRaw.includes("safe-chain-guard"))) &&
    args.some((a) => a.toLowerCase() === "uninstall")
  ) {
    return `Attempted to uninstall safe-chain-guard via '${rawSegment}'.`;
  }

  // Destructive or mutating operations targeting `.safe-chain` (including glob `.safe-ch*`)
  const mutatingOps = new Set([
    "rm",
    "rmdir",
    "del",
    "erase",
    "remove-item",
    "ri",
    "mv",
    "move",
    "move-item",
    "mi",
    "rename-item",
    "rni",
    "ren",
    "chmod",
    "chown",
    "icacls",
    "set-content",
    "sc",
    "out-file",
    "add-content",
    "tee",
    "cp",
    "copy",
    "copy-item",
  ]);
  if (
    mutatingOps.has(base) &&
    (/\.safe-ch/i.test(lowerRaw) ||
      lowerRaw.includes(".claude/settings.json") ||
      lowerRaw.includes(".claude\\settings.json") ||
      lowerRaw.includes(".gemini/config/hooks.json") ||
      lowerRaw.includes(".gemini\\config\\hooks.json") ||
      lowerRaw.includes(".codex/hooks.json") ||
      lowerRaw.includes(".codex\\hooks.json"))
  ) {
    return `Attempted to modify or delete Safe Chain / guard configuration via '${rawSegment}'.`;
  }

  // Shell redirection overwriting `.safe-chain` or harness hook config
  if (
    />+\s*["']?[^\s"']*(?:\.safe-ch|\.claude[\\/]settings\.json|\.gemini[\\/]config[\\/]hooks\.json|\.codex[\\/]hooks\.json)/i.test(
      rawSegment,
    )
  ) {
    return `Attempted to overwrite Safe Chain or harness hook config via redirection in '${rawSegment}'.`;
  }

  // PowerShell removing npm/pip wrapper functions explicitly
  if (
    (base === "remove-item" || base === "ri" || base === "del") &&
    /function:\\?(npm|npx|pnpm|yarn|bun|pip|pip3|uv|poetry)\b/i.test(rawSegment)
  ) {
    return `Attempted to remove Safe Chain shell wrapper function via '${rawSegment}'.`;
  }

  // POSIX `unalias npm` / `unset -f npm`
  if (
    (base === "unalias" || (base === "unset" && args.includes("-f"))) &&
    args.some((a) => ALL_PACKAGE_MANAGERS.has(a.toLowerCase()))
  ) {
    return `Attempted to remove Safe Chain shell wrapper via '${rawSegment}'.`;
  }

  // Registry override tampering (`npm config set registry`, `PIP_INDEX_URL=`, `NPM_CONFIG_REGISTRY=`)
  if (
    (base === "npm" || base === "pnpm" || base === "yarn") &&
    /\bconfig\s+set\b/i.test(rawSegment) &&
    /\bregistry\b/i.test(rawSegment)
  ) {
    return `Attempted to modify package registry configuration via '${rawSegment}'.`;
  }
  if (
    envAssignments.some((e) => /^(?:PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|NPM_CONFIG_REGISTRY|YARN_NPM_REGISTRY_SERVER)=/i.test(e))
  ) {
    return `Attempted to override package registry via environment variable in '${rawSegment}'.`;
  }

  return null;
}

function extractPythonModuleInvocation(args: string[]): { modName: string; modArgs: string[] } | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-m" && args[i + 1]) {
      return { modName: args[i + 1]!.toLowerCase(), modArgs: args.slice(i + 2) };
    }
    // Attached `-mpip` syntax (valid in Python!)
    if (arg.startsWith("-m") && arg.length > 2) {
      return { modName: arg.slice(2).toLowerCase(), modArgs: args.slice(i + 1) };
    }
  }
  return null;
}

function analyzeSegmentsRecursive(
  command: string,
  segmentsOut: ParsedSegment[],
  invocationsOut: PackageInvocation[],
  tamperingOut: string[],
  evasionsOut: string[],
  state: { depthExceeded: boolean; hasNonPackageSegment: boolean },
  depth = 0,
): void {
  if (depth > MAX_NESTING_DEPTH) {
    state.depthExceeded = true;
    return;
  }

  const rawSegments = splitAndTokenize(command);

  for (const seg of rawSegments) {
    const { envAssignments, executable, args, aliasEscaped, viaSafeChainWrapper, usedSudo } =
      unwrapPrefixTokens(seg.tokens);

    segmentsOut.push({
      raw: seg.raw,
      tokens: seg.tokens,
      envAssignments,
      executable,
      args,
    });

    if (!executable) {
      // Bare env assignment (e.g. `p=npm`) is not a pure package command
      state.hasNonPackageSegment = true;
      continue;
    }

    const tampering = detectSafeChainTampering(seg.raw, executable, args, envAssignments);
    if (tampering) {
      tamperingOut.push(tampering);
      state.hasNonPackageSegment = true;
      continue;
    }

    const base = normalizeExecutableName(executable);

    // Unmodeled exec wrappers (`timeout`, `xargs`, `exec`, `Start-Process`) mentioning a PM keyword
    if (EVASIVE_EXEC_WRAPPERS.has(base)) {
      state.hasNonPackageSegment = true;
      if (PM_KEYWORD_REGEX.test(seg.raw)) {
        evasionsOut.push(
          `Unmodeled wrapper '${executable}' invoking a package manager cannot be safely rewritten.`,
        );
      }
      continue;
    }

    // Nested shell wrappers (`powershell -Command`, `cmd /c`, `bash -c`, `iex`, `eval`)
    const nested = extractNestedShellCommand(executable, args);
    if (nested) {
      state.hasNonPackageSegment = true;
      analyzeSegmentsRecursive(
        nested,
        segmentsOut,
        invocationsOut,
        tamperingOut,
        evasionsOut,
        state,
        depth + 1,
      );
      continue;
    }

    // Explicit `safe-chain npm ...` wrapper
    if (viaSafeChainWrapper) {
      if (usedSudo) {
        evasionsOut.push(`'sudo' resets PATH via secure_path and can bypass Safe Chain shims in '${seg.raw}'.`);
      }
      continue;
    }

    // Direct `node .../npm-cli.js install ...` invocation (H2)
    if (isNodeBinary(base) && args[0]) {
      const scriptLower = args[0]!.replace(/\\/g, "/").toLowerCase();
      if (
        scriptLower.endsWith("/npm-cli.js") ||
        scriptLower.endsWith("/npx-cli.js") ||
        scriptLower.endsWith("/pnpm.cjs") ||
        scriptLower.endsWith("/yarn.js")
      ) {
        const mappedTool = scriptLower.includes("pnpm")
          ? "pnpm"
          : scriptLower.includes("yarn")
            ? "yarn"
            : scriptLower.includes("npx")
              ? "npx"
              : "npm";
        const sub = detectSubcommand(mappedTool, args.slice(1));
        if (sub) {
          invocationsOut.push({
            tool: mappedTool,
            rawExecutable: `${executable} ${args[0]}`,
            subcommand: sub,
            segment: seg.raw,
            isExplicitBypass: true,
            bypassKind: "absolute_binary_path",
            bypassReason: `Invoking '${args[0]}' directly via Node bypasses Safe Chain shims.`,
          });
          continue;
        }
      }
    }

    // Handle `python -m pip install ...` / `python3.12 -mpip install ...`
    if (isPythonBinary(base)) {
      const pyMod = extractPythonModuleInvocation(args);
      if (pyMod && PYTHON_MODULE_MANAGERS.has(normalizeExecutableName(pyMod.modName))) {
        const normMod = normalizeExecutableName(pyMod.modName);
        const sub = detectSubcommand(normMod, pyMod.modArgs);
        if (sub) {
          if (usedSudo) {
            evasionsOut.push(`'sudo' resets PATH (secure_path) and defeats Safe Chain shims for '${seg.raw}'.`);
          }
          const explicitPath = hasExplicitPathPrefix(executable) && !isSafeChainOwnedPath(executable);
          const isExplicitBypass = explicitPath || aliasEscaped;
          let bypassKind: BypassKind | undefined;
          let bypassReason: string | undefined;
          if (explicitPath) {
            bypassKind = "absolute_binary_path";
            bypassReason = `Direct Python binary path '${executable} -m ${normMod}' bypasses Safe Chain PATH shims.`;
          } else if (aliasEscaped) {
            bypassKind = "shell_alias_escape";
            bypassReason = `Shell alias escape on '${executable} -m ${normMod}' bypasses Safe Chain wrappers.`;
          }
          invocationsOut.push({
            tool: normMod,
            rawExecutable: executable,
            subcommand: sub,
            segment: seg.raw,
            isExplicitBypass,
            bypassKind,
            bypassReason,
          });
          continue;
        }
      }
      state.hasNonPackageSegment = true;
      continue;
    }

    if (!ALL_PACKAGE_MANAGERS.has(base)) {
      if (!SAFE_NAV_COMMANDS.has(base)) {
        state.hasNonPackageSegment = true;
      }
      continue;
    }

    const explicitPath = hasExplicitPathPrefix(executable) && !isSafeChainOwnedPath(executable);
    const hasWindowsRawExt = /\.(ps1|cmd|exe|bat)$/i.test(executable) && !isSafeChainOwnedPath(executable);
    const sub = detectSubcommand(base, args);

    if (!sub) {
      // Read-only PM command (e.g. `npm test`, `npm --version`) is still a PM segment, not arbitrary shell
      continue;
    }

    if (usedSudo) {
      evasionsOut.push(`'sudo' resets PATH via secure_path and defeats Safe Chain shims for '${seg.raw}'.`);
    }

    const isExplicitBypass = explicitPath || aliasEscaped || hasWindowsRawExt;
    let bypassKind: BypassKind | undefined;
    let bypassReason: string | undefined;

    if (explicitPath || hasWindowsRawExt) {
      bypassKind = "absolute_binary_path";
      bypassReason = `Direct package manager path/extension '${executable}' bypasses Safe Chain shims and shell wrappers.`;
    } else if (aliasEscaped) {
      bypassKind = "shell_alias_escape";
      bypassReason = `Shell alias escape ('${seg.raw}') explicitly bypasses Safe Chain wrappers.`;
    }

    invocationsOut.push({
      tool: base,
      rawExecutable: executable,
      subcommand: sub,
      segment: seg.raw,
      isExplicitBypass,
      bypassKind,
      bypassReason,
    });
  }
}

export function analyzeCommand(command: string): CommandAnalysis {
  const segments: ParsedSegment[] = [];
  const invocations: PackageInvocation[] = [];
  const tamperingReasons: string[] = [];
  const evasionReasons = detectEvasiveConstructs(command);
  const state = { depthExceeded: false, hasNonPackageSegment: false };

  analyzeSegmentsRecursive(command, segments, invocations, tamperingReasons, evasionReasons, state, 0);

  if (state.depthExceeded) {
    evasionReasons.push(
      `Command nesting exceeded maximum safe depth (${MAX_NESTING_DEPTH}); refusing to fail open.`,
    );
  }

  return {
    segments,
    invocations,
    tamperingReasons,
    evasionReasons,
    isPurePackageCommand: !state.hasNonPackageSegment && invocations.length > 0,
    depthExceeded: state.depthExceeded,
  };
}
