import type {
  BypassKind,
  CommandAnalysis,
  PackageInvocation,
  ParsedSegment,
  ShellFlavor,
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

/** Unmodeled execution wrappers that can hide package manager invocations (H1 + H2). */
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
  "doas",
  "su",
  "wsl",
  "find",
  "script",
  "set-alias",
  "sal",
  "new-alias",
]);

/** Shell compound keywords stripped before the actual command (H2). */
const SHELL_CONTROL_KEYWORDS = new Set([
  "!",
  "if",
  "then",
  "elif",
  "else",
  "fi",
  "do",
  "done",
  "try",
  "catch",
  "finally",
  "while",
  "until",
]);

/** Pure directory-change commands allowed alongside package installs in compound pure commands. */
const SAFE_NAV_COMMANDS = new Set(["cd", "set-location", "sl", "pushd", "push-location"]);

/** Read-only output filters allowed after `|` on `ask`-mode harnesses (M1, never on Codex `allow`). */
const SAFE_READONLY_PIPE_SINKS = new Set([
  "tail",
  "head",
  "cat",
  "select-object",
  "select",
  "out-string",
  "measure-object",
  "wc",
  "more",
]);

const TRANSPARENT_PREFIXES = new Set([
  "env",
  "nohup",
  "time",
  "nice",
  "ionice",
  "stdbuf",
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

const INSTALL_ACTION_REGEX =
  /\b(install|add|dlx|ci|upgrade|update|sync|wheel|download|pack|dedupe)\b/i;

const OBFUSCATED_PM_REGEX =
  /(?:^|[\s;&|("'`{])(?:n[\\`^]p[\\`^]?m|np[\\`^]m|n[\\`^]px|p[\\`^]i[\\`^]?p|pi[\\`^]p|p[\\`^]npm|y[\\`^]arn|b[\\`^]un|u[\\`^]v|po[\\`^]etry|pd[\\`^]m)(?:[\s"'}]|$)/i;

const FUNCTION_SHADOW_REGEX =
  /(?:^|[;\n&|{]\s*)(?:function\s+)?(npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm)\s*(?:\(\s*\))?\s*\{/i;

// Matches PowerShell -e, -ec, -en, -enc, -enco, -encod, -encode, ..., -encodedcommand (H2)
const ENCODED_PS_REGEX =
  /\b(?:powershell|pwsh)(?:\.exe)?\b[^\n;|&]*\s-e(?:n(?:c(?:o(?:d(?:e(?:d(?:c(?:o(?:m(?:m(?:a(?:n(?:d)?)?)?)?)?)?)?)?)?)?)?)?|c)?\s+[A-Za-z0-9+/=]{8,}/i;

const PIPE_TO_SHELL_REGEX =
  /\|\s*(?:\/[^\s]*\/)?(?:sh|bash|zsh|dash|ash|powershell|pwsh|cmd|iex|invoke-expression)(?:\.exe)?(?:\s|$)/i;

/**
 * Splits a shell command line into segments on unquoted control operators
 * (`&&`, `||`, `;`, `|`, `&`, newlines, subshell parens, `{`/`}`) and tokenizes
 * each segment while tracking the operator that preceded it.
 */
export interface TokenizedSegment {
  raw: string;
  tokens: string[];
  precedingOperator: string;
  /** True when output is redirected to a real file (not `2>&1`, `/dev/null` or `$null`). */
  writesToFile: boolean;
}

const NULL_DEVICES = new Set(["/dev/null", "$null"]);

export function splitAndTokenize(command: string): TokenizedSegment[] {
  const results: TokenizedSegment[] = [];
  let writesToFile = false;
  /** Set after a redirection operator: the next word is its target, not an argument. */
  let pendingRedirect: { output: boolean; duplicatesFd: boolean } | null = null;
  let tokens: string[] = [];
  let current = "";
  let hasToken = false;
  let segStart = 0;
  let quote: "'" | '"' | null = null;
  let precedingOperator = "";

  const pushToken = (): void => {
    if (hasToken || current.length > 0) {
      if (pendingRedirect) {
        const isFdCopy = pendingRedirect.duplicatesFd && /^(?:\d+-?|-)$/.test(current);
        if (pendingRedirect.output && !isFdCopy && !NULL_DEVICES.has(current.toLowerCase())) {
          writesToFile = true;
        }
        pendingRedirect = null;
      } else {
        tokens.push(current);
      }
      current = "";
      hasToken = false;
    }
  };

  const pushSegment = (endIndex: number, nextOperator: string): void => {
    pushToken();
    const raw = command.slice(segStart, endIndex).trim();
    if (tokens.length > 0 || writesToFile) {
      results.push({ raw, tokens, precedingOperator, writesToFile });
    }
    tokens = [];
    writesToFile = false;
    pendingRedirect = null;
    precedingOperator = nextOperator;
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

    // Redirections (`2>&1`, `> file`, `*>$null`, `< file`). Shells strip these before running the
    // command, wherever they appear, so `>log npm install` still runs npm. Heredocs and process
    // substitution are left alone, as are escaped operators (`\\>`).
    const isRedirect =
      (ch === ">" && next !== "(") || (ch === "<" && next !== "<" && next !== "(" && command[i - 1] !== "<");
    if (isRedirect && !/[\\`^]/.test(command[i - 1] ?? "")) {
      const isFdPrefix = /^(?:\d+|\*)$/.test(current) && /[\d*]/.test(command[i - 1] ?? "");
      if (isFdPrefix) {
        current = "";
        hasToken = false;
      } else {
        pushToken();
      }
      let output = ch === ">";
      if (command[i + 1] === ">" || (output && command[i + 1] === "|")) {
        output = true;
        i++;
      }
      const duplicatesFd = command[i + 1] === "&";
      if (duplicatesFd) i++;
      pendingRedirect = { output, duplicatesFd };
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
    if (ch === "&" && next === "&") {
      pushSegment(i, "&&");
      i++;
      segStart = i + 1;
      continue;
    }

    if (ch === "|" && next === "|") {
      pushSegment(i, "||");
      i++;
      segStart = i + 1;
      continue;
    }

    if (ch === ";" || ch === "|" || ch === "\n" || ch === "\r") {
      pushSegment(i, ch === "\r" ? "\n" : ch);
      segStart = i + 1;
      continue;
    }

    // Subshell / grouping delimiters: `(npm install)`, `$(npm install)`, `{ npm install; }` (H2)
    if (ch === "$" && next === "(") {
      pushSegment(i, "$(");
      i++;
      segStart = i + 1;
      continue;
    }

    if (ch === "(" || ch === ")" || ch === "{" || ch === "}") {
      pushSegment(i, ch);
      segStart = i + 1;
      continue;
    }

    if (ch === "&" && next !== "&") {
      pushSegment(i, "&");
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

  pushSegment(command.length, "");
  return results;
}

/**
 * Extract the exact binary basename (lowercased, stripping directory & Windows exec extension,
 * preserving version numbers like `pip3.12`, `python3.12`, `py`, `corepack`).
 */
export function extractRawBinaryName(rawToken: string): string {
  const cleaned = rawToken.replace(/^\\+/, "");
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = (lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned).toLowerCase();
  return base.replace(/\.(cmd|exe|ps1|bat|sh|cjs|mjs|js)$/i, "");
}

/**
 * Extract normalized lowercase executable name for policy matching:
 * - Strips `@version` suffixes (e.g. `pnpm@9` -> `pnpm`)
 * - Normalizes versioned pip binaries (`pip3.12` -> `pip3`)
 */
export function normalizeExecutableName(rawToken: string): string {
  let base = extractRawBinaryName(rawToken);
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

/** Point the agent at a form that keeps the virtualenv AND goes through Safe Chain. */
function venvHint(executable: string): string {
  const match = /^(.+[\\/])(bin|scripts)[\\/](?:pip|python)[\d.]*(?:\.exe)?$/i.exec(executable);
  if (!match) return "";
  const activate =
    match[2]!.toLowerCase() === "bin"
      ? `source ${match[1]}bin/activate && `
      : `${match[1]}Scripts\\Activate.ps1; `;
  return ` For a virtualenv, activate it in the same command: '${activate}pip install <package>'.`;
}

function isEnvAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

/**
 * Inverted-default scanner for unmodeled/evasive shell constructs (H1 + H2 + M1).
 * Note: Backtick command-substitution detection is gated on `shell === "bash"`
 * because backtick is the escape character in PowerShell (M1 #2).
 */
function detectEvasiveConstructs(rawCommand: string, shell: ShellFlavor): string[] {
  const reasons: string[] = [];

  if (ENCODED_PS_REGEX.test(rawCommand)) {
    reasons.push("Encoded PowerShell command (-EncodedCommand) prevents Safe Chain inspection.");
  }

  if (/\[scriptblock\]::create/i.test(rawCommand)) {
    reasons.push("Dynamic PowerShell [scriptblock]::Create prevents Safe Chain inspection.");
  }

  if (OBFUSCATED_PM_REGEX.test(rawCommand)) {
    reasons.push("Obfuscated package manager token (mid-word escape \\, `, or ^) detected.");
  }

  if (FUNCTION_SHADOW_REGEX.test(rawCommand)) {
    reasons.push("Shell function redefinition for a package manager can shadow Safe Chain shims.");
  }

  if (INSTALL_ACTION_REGEX.test(rawCommand)) {
    if (/(?:^|[\s;&|("'`{])(?:[a-z]+\$(?:\(|\{)[a-z0-9_]*[)}][a-z]+|\$\([^)]*\))/i.test(rawCommand)) {
      reasons.push("Dynamic command substitution or mid-token expansion near a package install action.");
    }
    if (
      /(?:\/|\\)(?:np\?|n\[p\]m|pi\?|p\[i\]p|yar\?|pnp\?)\b/i.test(rawCommand) ||
      /(?:\/|\\)[a-z]*[\?\*\[]+[a-z]*\s+(?:install|add|ci|dlx)\b/i.test(rawCommand)
    ) {
      reasons.push("Globbed binary path next to a package install action bypasses Safe Chain.");
    }
    if (/&\s*\(\s*['"][^'"]+['"]\s*\+\s*['"][^'"]+['"]\s*\)/i.test(rawCommand)) {
      reasons.push("PowerShell string-concatenated command invocation near a package install action.");
    }
    if (/(?:<<<|<\()/.test(rawCommand)) {
      reasons.push("Here-string (<<<) or process substitution (<() near a package install action.");
    }
  }

  const mentionsPm = PM_KEYWORD_REGEX.test(rawCommand);
  if (!mentionsPm) {
    return reasons;
  }

  if (/"[^"]*\$\([^)]+\)/i.test(rawCommand)) {
    reasons.push("Command substitution $(...) inside double quotes alongside a package manager command.");
  }

  // Bash backtick command substitution — ONLY on bash (M1 #2: PowerShell uses ` as escape!)
  if (shell === "bash" && /`[^`]+`/.test(rawCommand)) {
    reasons.push("Backtick command substitution alongside a package manager command.");
  }

  if (
    /\b(?:node|nodejs|python\d*(?:\.\d+)*|py|perl|ruby)(?:\.exe)?\b[^\n;|&]*\s-(?:e|c)\s+(?:"[^"]*(?:npm|npx|pnpm|yarn|bun|pip\d*|uv|poetry|pdm)[^"]*"|'[^']*(?:npm|npx|pnpm|yarn|bun|pip\d*|uv|poetry|pdm)[^']*')/i.test(
      rawCommand,
    )
  ) {
    reasons.push("Inline interpreter one-liner (-e/-c) referencing a package manager cannot be safely wrapped.");
  }

  if (/"[^"]*\\"\s*[;&|][^"]*(?:npm|npx|pnpm|pnpx|yarn|bun|bunx|pip\d*|pipx|uv|uvx|poetry|pdm)/i.test(rawCommand)) {
    reasons.push("Ambiguous \\\" quote escaping next to a package manager command (PowerShell/Bash quoting differential).");
  }

  if (PIPE_TO_SHELL_REGEX.test(rawCommand)) {
    reasons.push("Piping command text containing a package manager directly into a shell interpreter.");
  }

  if (/\$env:path\s*=/i.test(rawCommand)) {
    reasons.push("Inline $env:PATH modification in a package manager command can override Safe Chain shims.");
  }

  if (/(?:^|[\s;&|])(?:export\s+)?PATH\s*=/i.test(rawCommand)) {
    reasons.push("Inline PATH override in a package manager command can defeat Safe Chain shims.");
  }

  if (/(?:^|[;\n&|{]\s*)(?:&\s*)?\$[A-Za-z_{][A-Za-z0-9_}]*\s+(?:install|i|add|ci|dlx|exec|pip|run|sync|update|upgrade)\b/i.test(rawCommand)) {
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
  viaCorepack: boolean;
  usedSudo: boolean;
} {
  const envAssignments: string[] = [];
  let idx = 0;
  let aliasEscaped = false;
  let viaSafeChainWrapper = false;
  let viaCorepack = false;
  let usedSudo = false;

  while (idx < tokens.length) {
    const tok = tokens[idx]!;

    if (tok === "&" || tok === "." || SHELL_CONTROL_KEYWORDS.has(tok.toLowerCase())) {
      idx++;
      continue;
    }

    if (tok.toLowerCase() === "for" && tokens.some((t) => t.toLowerCase() === "in")) {
      return {
        envAssignments,
        executable: "",
        args: [],
        aliasEscaped,
        viaSafeChainWrapper,
        viaCorepack,
        usedSudo,
      };
    }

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

    if (base === "corepack") {
      viaCorepack = true;
      idx++;
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        idx++;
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
        if (
          (base === "env" && (flag === "-u" || flag === "-C")) ||
          (base === "nice" && flag === "-n") ||
          (base === "ionice" && (flag === "-c" || flag === "-n" || flag === "-p"))
        ) {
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
  return { envAssignments, executable, args, aliasEscaped, viaSafeChainWrapper, viaCorepack, usedSudo };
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

function hasRegistryOverrideFlag(tool: string, args: string[]): string | null {
  for (const arg of args) {
    const lower = arg.toLowerCase();
    if (
      lower === "--registry" ||
      lower.startsWith("--registry=") ||
      lower === "--index-url" ||
      lower.startsWith("--index-url=") ||
      lower === "--extra-index-url" ||
      lower.startsWith("--extra-index-url=") ||
      lower === "--find-links" ||
      lower.startsWith("--find-links=") ||
      ((tool === "pip" || tool === "pip3" || tool === "uv") && (lower === "-i" || lower === "-f"))
    ) {
      return arg;
    }
  }
  return null;
}

function detectSafeChainTampering(
  rawSegment: string,
  executable: string,
  args: string[],
  envAssignments: string[],
): string | null {
  const base = normalizeExecutableName(executable);
  const lowerRaw = rawSegment.toLowerCase();

  if (base === "safe-chain") {
    const first = firstNonFlagToken(args);
    if (first && (first.token === "uninstall" || first.token === "remove" || first.token === "teardown")) {
      return `Attempted to disable Aikido Safe Chain via '${rawSegment}'.`;
    }
  }

  if (
    (base === "safe-chain-guard" || (isNodeBinary(base) && lowerRaw.includes("safe-chain-guard"))) &&
    args.some((a) => a.toLowerCase() === "uninstall")
  ) {
    return `Attempted to uninstall safe-chain-guard via '${rawSegment}'.`;
  }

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
      lowerRaw.includes(".claude/settings") ||
      lowerRaw.includes(".claude\\settings") ||
      lowerRaw.includes(".gemini/config/hooks.json") ||
      lowerRaw.includes(".gemini\\config\\hooks.json") ||
      lowerRaw.includes(".codex/hooks.json") ||
      lowerRaw.includes(".codex\\hooks.json"))
  ) {
    return `Attempted to modify or delete Safe Chain / guard configuration via '${rawSegment}'.`;
  }

  if (
    />+\s*["']?[^\s"']*(?:\.safe-ch|\.claude[\\/]settings|\.gemini[\\/]config[\\/]hooks\.json|\.codex[\\/]hooks\.json|\.npmrc|\.yarnrc|pip\.conf|pip\.ini)/i.test(
      rawSegment,
    )
  ) {
    return `Attempted to overwrite Safe Chain, hook config, or registry config via redirection in '${rawSegment}'.`;
  }

  if (
    (base === "remove-item" || base === "ri" || base === "del") &&
    /function:\\?(npm|npx|pnpm|yarn|bun|pip|pip3|uv|poetry)\b/i.test(rawSegment)
  ) {
    return `Attempted to remove Safe Chain shell wrapper function via '${rawSegment}'.`;
  }

  if (
    (base === "unalias" || (base === "unset" && args.includes("-f"))) &&
    args.some((a) => ALL_PACKAGE_MANAGERS.has(a.toLowerCase()))
  ) {
    return `Attempted to remove Safe Chain shell wrapper via '${rawSegment}'.`;
  }

  if (
    (base === "npm" || base === "pnpm" || base === "yarn") &&
    /\bconfig\s+set\b/i.test(rawSegment) &&
    /\bregistry\b/i.test(rawSegment)
  ) {
    return `Attempted to modify package registry configuration via '${rawSegment}'.`;
  }

  if (
    envAssignments.some((e) =>
      /^(?:PIP_INDEX_URL|PIP_EXTRA_INDEX_URL|NPM_CONFIG_REGISTRY|NPM_CONFIG_USERCONFIG|YARN_NPM_REGISTRY_SERVER|UV_INDEX_URL|UV_DEFAULT_INDEX)=/i.test(
        e,
      ),
    )
  ) {
    return `Attempted to override package registry/config via environment variable in '${rawSegment}'.`;
  }

  return null;
}

function extractPythonModuleInvocation(args: string[]): { modName: string; modArgs: string[] } | null {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "-m" && args[i + 1]) {
      return { modName: args[i + 1]!.toLowerCase(), modArgs: args.slice(i + 2) };
    }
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
  state: {
    depthExceeded: boolean;
    hasNonPackageSegment: boolean;
    hasUnsafeNonPackageSegment: boolean;
  },
  depth = 0,
): void {
  if (depth > MAX_NESTING_DEPTH) {
    state.depthExceeded = true;
    return;
  }

  const rawSegments = splitAndTokenize(command);

  for (const seg of rawSegments) {
    const {
      envAssignments,
      executable,
      args,
      aliasEscaped,
      viaSafeChainWrapper,
      viaCorepack,
      usedSudo,
    } = unwrapPrefixTokens(seg.tokens);

    // A file redirect can overwrite anything the user can write, so it is never "pure".
    if (seg.writesToFile) {
      state.hasNonPackageSegment = true;
    }
    if (seg.tokens.length === 0) {
      continue;
    }

    segmentsOut.push({
      raw: seg.raw,
      tokens: seg.tokens,
      envAssignments,
      executable,
      args,
      precedingOperator: seg.precedingOperator,
    });

    if (!executable) {
      state.hasNonPackageSegment = true;
      state.hasUnsafeNonPackageSegment = true;
      continue;
    }

    const tampering = detectSafeChainTampering(seg.raw, executable, args, envAssignments);
    if (tampering) {
      tamperingOut.push(tampering);
      state.hasNonPackageSegment = true;
      state.hasUnsafeNonPackageSegment = true;
      continue;
    }

    const base = normalizeExecutableName(executable);
    const rawBin = extractRawBinaryName(executable);

    if (EVASIVE_EXEC_WRAPPERS.has(base)) {
      state.hasNonPackageSegment = true;
      state.hasUnsafeNonPackageSegment = true;
      if (PM_KEYWORD_REGEX.test(seg.raw) || base === "set-alias" || base === "sal" || base === "new-alias") {
        evasionsOut.push(
          `Unmodeled wrapper '${executable}' cannot be safely verified or rewritten.`,
        );
      }
      continue;
    }

    const nested = extractNestedShellCommand(executable, args);
    if (nested) {
      state.hasNonPackageSegment = true;
      state.hasUnsafeNonPackageSegment = true;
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

    if (viaSafeChainWrapper) {
      if (usedSudo) {
        evasionsOut.push(`'sudo' resets PATH via secure_path and can bypass Safe Chain shims in '${seg.raw}'.`);
      }
      continue;
    }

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
            actualBinary: rawBin,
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

    if (isPythonBinary(base)) {
      const pyMod = extractPythonModuleInvocation(args);
      if (pyMod && PYTHON_MODULE_MANAGERS.has(normalizeExecutableName(pyMod.modName))) {
        const normMod = normalizeExecutableName(pyMod.modName);
        const sub = detectSubcommand(normMod, pyMod.modArgs);
        if (sub) {
          const regFlag = hasRegistryOverrideFlag(normMod, pyMod.modArgs);
          if (regFlag) {
            tamperingOut.push(`Inline registry override flag '${regFlag}' in '${seg.raw}' is not permitted.`);
          }
          if (usedSudo) {
            evasionsOut.push(`'sudo' resets PATH (secure_path) and defeats Safe Chain shims for '${seg.raw}'.`);
          }
          const explicitPath = hasExplicitPathPrefix(executable) && !isSafeChainOwnedPath(executable);
          const isExplicitBypass = explicitPath || aliasEscaped;
          let bypassKind: BypassKind | undefined;
          let bypassReason: string | undefined;
          if (explicitPath) {
            bypassKind = "absolute_binary_path";
            bypassReason = `Direct Python binary path '${executable} -m ${normMod}' bypasses Safe Chain PATH shims.${venvHint(executable)}`;
          } else if (aliasEscaped) {
            bypassKind = "shell_alias_escape";
            bypassReason = `Shell alias escape on '${executable} -m ${normMod}' bypasses Safe Chain wrappers.`;
          }
          invocationsOut.push({
            tool: normMod,
            actualBinary: rawBin,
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
      state.hasUnsafeNonPackageSegment = true;
      continue;
    }

    if (!ALL_PACKAGE_MANAGERS.has(base)) {
      if (SAFE_NAV_COMMANDS.has(base)) {
        continue;
      }
      if (
        seg.precedingOperator === "|" &&
        SAFE_READONLY_PIPE_SINKS.has(base) &&
        !seg.writesToFile
      ) {
        state.hasNonPackageSegment = true;
        continue;
      }
      state.hasNonPackageSegment = true;
      state.hasUnsafeNonPackageSegment = true;
      continue;
    }

    const explicitPath = hasExplicitPathPrefix(executable) && !isSafeChainOwnedPath(executable);
    const hasWindowsRawExt = /\.(ps1|cmd|exe|bat)$/i.test(executable) && !isSafeChainOwnedPath(executable);
    const sub = detectSubcommand(base, args);

    if (!sub) {
      if (!isHelpOrVersionOnly(args)) {
        state.hasNonPackageSegment = true;
        state.hasUnsafeNonPackageSegment = true;
      }
      continue;
    }

    const regFlag = hasRegistryOverrideFlag(base, args);
    if (regFlag) {
      tamperingOut.push(`Inline registry override flag '${regFlag}' in '${seg.raw}' is not permitted.`);
    }

    if (usedSudo) {
      evasionsOut.push(`'sudo' resets PATH via secure_path and defeats Safe Chain shims for '${seg.raw}'.`);
    }

    const isExplicitBypass = explicitPath || aliasEscaped || hasWindowsRawExt;
    let bypassKind: BypassKind | undefined;
    let bypassReason: string | undefined;

    if (explicitPath || hasWindowsRawExt) {
      bypassKind = "absolute_binary_path";
      bypassReason = `Direct package manager path/extension '${executable}' bypasses Safe Chain shims and shell wrappers.${venvHint(executable)}`;
    } else if (aliasEscaped) {
      bypassKind = "shell_alias_escape";
      bypassReason = `Shell alias escape ('${seg.raw}') explicitly bypasses Safe Chain wrappers.`;
    }

    invocationsOut.push({
      tool: base,
      actualBinary: viaCorepack ? "corepack" : rawBin,
      rawExecutable: executable,
      subcommand: sub,
      segment: seg.raw,
      isExplicitBypass,
      bypassKind,
      bypassReason,
    });
  }
}

export function analyzeCommand(command: string, shell: ShellFlavor = "bash"): CommandAnalysis {
  const segments: ParsedSegment[] = [];
  const invocations: PackageInvocation[] = [];
  const tamperingReasons: string[] = [];
  const evasionReasons = detectEvasiveConstructs(command, shell);
  const state = {
    depthExceeded: false,
    hasNonPackageSegment: false,
    hasUnsafeNonPackageSegment: false,
  };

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
    isPureWithSafeOutputPipe: !state.hasUnsafeNonPackageSegment && invocations.length > 0,
    depthExceeded: state.depthExceeded,
  };
}
