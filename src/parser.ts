import type {
  BypassKind,
  CommandAnalysis,
  PackageInvocation,
  ParsedSegment,
} from "./types.ts";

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

const PYTHON_BINARIES = new Set(["python", "python3", "py"]);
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

const TRANSPARENT_PREFIXES = new Set([
  "sudo",
  "env",
  "nohup",
  "time",
  "nice",
  "ionice",
  "stdbuf",
  "corepack",
]);

/**
 * Splits a shell command line into segments on unquoted control operators
 * (`&&`, `||`, `;`, `|`, `&`, newlines) and tokenizes each segment while
 * respecting single quotes, double quotes, and escape characters.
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
        // Keep standard escaped quotes/backslashes inside double quotes,
        // while preserving Windows paths like "C:\Program Files\nodejs\npm.cmd".
        current += next;
        i++;
      } else if (ch === "`" && next !== undefined) {
        // PowerShell backtick escape inside double quotes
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

    // Check PowerShell call operator `&` at the start of a segment (e.g. `& "C:\...\npm.cmd" i`)
    if (ch === "&" && next !== "&" && tokens.length === 0 && current.length === 0) {
      current = "&";
      hasToken = true;
      pushToken();
      continue;
    }

    // Control operators
    if (
      (ch === "&" && next === "&") ||
      (ch === "|" && next === "|")
    ) {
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
      // Background operator `&` (or cmd `&`)
      pushSegment(i);
      segStart = i + 1;
      continue;
    }

    if (ch === " " || ch === "\t") {
      pushToken();
      continue;
    }

    // Preserve Windows paths and leading POSIX alias escapes (`\npm`),
    // only unescaping space after backslash when not looking like a Windows drive/path.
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

/** Extract lowercase basename without Windows executable extensions (.cmd, .exe, .ps1, .bat). */
export function normalizeExecutableName(rawToken: string): string {
  const cleaned = rawToken.replace(/^\\+/, ""); // strip leading POSIX alias escape (\npm)
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = (lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned).toLowerCase();
  return base.replace(/\.(cmd|exe|ps1|bat|sh)$/i, "");
}

function isSafeChainOwnedPath(rawToken: string): boolean {
  const normalized = rawToken.replace(/\\/g, "/").toLowerCase();
  return normalized.includes("/.safe-chain/") || normalized.startsWith(".safe-chain/");
}

function hasExplicitPathPrefix(rawToken: string): boolean {
  const cleaned = rawToken.replace(/^\\+/, "");
  return (
    cleaned.includes("/") ||
    cleaned.includes("\\") ||
    /^[a-zA-Z]:/.test(cleaned)
  );
}

function isEnvAssignment(token: string): boolean {
  // POSIX: FOO=bar ; PowerShell: $env:FOO=... handled as statement
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function unwrapPrefixTokens(tokens: string[]): {
  envAssignments: string[];
  executable: string;
  args: string[];
  aliasEscaped: boolean;
  viaSafeChainWrapper: boolean;
} {
  const envAssignments: string[] = [];
  let idx = 0;
  let aliasEscaped = false;
  let viaSafeChainWrapper = false;

  // PowerShell call operator `&` or `.`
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

    if (base === "safe-chain") {
      // Peek ahead past flags to see if `safe-chain` is wrapping a package manager
      // (e.g. `safe-chain npm install foo`) vs. running a subcommand like `safe-chain uninstall`.
      let lookahead = idx + 1;
      while (lookahead < tokens.length && tokens[lookahead]!.startsWith("-")) {
        const flag = tokens[lookahead]!;
        lookahead++;
        if (
          !flag.includes("=") &&
          lookahead < tokens.length &&
          !ALL_PACKAGE_MANAGERS.has(normalizeExecutableName(tokens[lookahead]!)) &&
          !PYTHON_BINARIES.has(normalizeExecutableName(tokens[lookahead]!))
        ) {
          lookahead++;
        }
      }
      const wrappedBase = tokens[lookahead] ? normalizeExecutableName(tokens[lookahead]!) : "";
      if (ALL_PACKAGE_MANAGERS.has(wrappedBase) || PYTHON_BINARIES.has(wrappedBase)) {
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
      // Skip short flags on sudo/env (e.g., `env -u FOO`, `sudo -E`)
      while (idx < tokens.length && tokens[idx]!.startsWith("-")) {
        const flag = tokens[idx]!;
        idx++;
        if ((base === "env" && (flag === "-u" || flag === "-C")) || (base === "sudo" && flag === "-u")) {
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
  return { envAssignments, executable, args, aliasEscaped, viaSafeChainWrapper };
}

/** Extract inner command string from `sh -c "..."`, `powershell -Command "..."`, `cmd /c "..."`, `iex "..."`. */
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
    const arg = args[i]!.toLowerCase();
    if (
      arg === "-c" ||
      arg === "/c" ||
      arg === "-command" ||
      arg === "-cmd" ||
      arg === "--command" ||
      (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("c") && (base === "sh" || base === "bash" || base === "zsh"))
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
        i++; // skip the value belonging to this flag (e.g., `--prefix <dir>`, `-C <dir>`)
      }
      continue;
    }
    return { token: arg.toLowerCase(), index: i };
  }
  return null;
}

function isHelpOrVersionOnly(args: string[]): boolean {
  return args.length > 0 && args.every((a) => a === "-v" || a === "-V" || a === "--version" || a === "-h" || a === "--help");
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
    // Bare `yarn` with no subcommand runs `yarn install`!
    if (tool === "yarn") {
      return "install";
    }
    return null;
  }

  const sub = first.token;
  if (sub === "init" && (tool === "npm" || tool === "pnpm" || tool === "yarn" || tool === "bun")) {
    // Bare `npm init` / `npm init -y` only creates a local package.json without downloading packages.
    // Only `npm init <initializer>` (e.g. `npm init vite`) fetches `create-<initializer>` from the registry.
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next ? "init" : null;
  }

  if (tool === "npm" && sub === "audit") {
    const next = firstNonFlagToken(args.slice(first.index + 1));
    return next?.token === "fix" ? "audit fix" : null;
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

function detectSafeChainTampering(rawSegment: string, executable: string, args: string[]): string | null {
  const base = normalizeExecutableName(executable);
  const lowerRaw = rawSegment.toLowerCase();

  // Direct `safe-chain uninstall` or `safe-chain teardown`
  if (base === "safe-chain") {
    const first = firstNonFlagToken(args);
    if (first && (first.token === "uninstall" || first.token === "remove" || first.token === "teardown")) {
      return `Attempted to disable Aikido Safe Chain via '${rawSegment}'.`;
    }
  }

  // Deleting ~/.safe-chain directory or shims
  if (
    (base === "rm" || base === "rmdir" || base === "del" || base === "erase" || base === "remove-item" || base === "ri") &&
    lowerRaw.includes(".safe-chain")
  ) {
    return `Attempted to delete Safe Chain files via '${rawSegment}'.`;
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

  return null;
}

function isCommandAlreadyPrependingSafeChain(command: string): boolean {
  const lower = command.toLowerCase().replace(/\\/g, "/");
  return lower.includes(".safe-chain/shims") && lower.includes(".safe-chain/bin");
}

function analyzeSegmentsRecursive(
  command: string,
  segmentsOut: ParsedSegment[],
  invocationsOut: PackageInvocation[],
  tamperingOut: string[],
  depth = 0,
): void {
  if (depth > 3) return; // guard against deeply nested quotes

  const rawSegments = splitAndTokenize(command);

  for (const seg of rawSegments) {
    const { envAssignments, executable, args, aliasEscaped, viaSafeChainWrapper } =
      unwrapPrefixTokens(seg.tokens);

    segmentsOut.push({
      raw: seg.raw,
      tokens: seg.tokens,
      envAssignments,
      executable,
      args,
    });

    if (!executable) {
      continue;
    }

    const tampering = detectSafeChainTampering(seg.raw, executable, args);
    if (tampering) {
      tamperingOut.push(tampering);
      continue;
    }

    // Check nested shell invocations like `powershell -NoProfile -Command "npm install foo"`
    const nested = extractNestedShellCommand(executable, args);
    if (nested) {
      analyzeSegmentsRecursive(nested, segmentsOut, invocationsOut, tamperingOut, depth + 1);
      continue;
    }

    // If explicitly invoked via `safe-chain npm ...`, it's already protected!
    if (viaSafeChainWrapper) {
      continue;
    }

    const base = normalizeExecutableName(executable);

    // Handle `python -m pip install ...` / `py -3 -m pip install ...`
    if (PYTHON_BINARIES.has(base)) {
      const mIdx = args.indexOf("-m");
      if (mIdx >= 0 && args[mIdx + 1]) {
        const modName = args[mIdx + 1]!.toLowerCase();
        if (PYTHON_MODULE_MANAGERS.has(modName)) {
          const modArgs = args.slice(mIdx + 2);
          const sub = detectSubcommand(modName, modArgs);
          if (sub) {
            const explicitPath = hasExplicitPathPrefix(executable) && !isSafeChainOwnedPath(executable);
            const isExplicitBypass = explicitPath || aliasEscaped;
            let bypassKind: BypassKind | undefined;
            let bypassReason: string | undefined;
            if (explicitPath) {
              bypassKind = "absolute_binary_path";
              bypassReason = `Direct Python binary path '${executable} -m ${modName}' bypasses Safe Chain PATH shims.`;
            } else if (aliasEscaped) {
              bypassKind = "shell_alias_escape";
              bypassReason = `Shell alias escape on '${executable} -m ${modName}' bypasses Safe Chain wrappers.`;
            }
            invocationsOut.push({
              tool: modName,
              rawExecutable: executable,
              subcommand: sub,
              segment: seg.raw,
              isExplicitBypass,
              bypassKind,
              bypassReason,
            });
          }
        }
      }
      continue;
    }

    if (!ALL_PACKAGE_MANAGERS.has(base)) {
      continue;
    }

    const explicitPath = hasExplicitPathPrefix(executable) && !isSafeChainOwnedPath(executable);
    const hasWindowsRawExt = /\.(ps1|cmd|exe|bat)$/i.test(executable) && !isSafeChainOwnedPath(executable);
    const sub = detectSubcommand(base, args);

    // Even if subcommand isn't an install, an explicit bypass to a raw package manager binary
    // with install-like args OR any explicit bypass on a package-fetching command is flagged.
    if (!sub && !explicitPath && !aliasEscaped) {
      continue;
    }

    // If it's a read-only command like `/usr/bin/npm --version`, don't false-positive.
    if (!sub && isHelpOrVersionOnly(args)) {
      continue;
    }

    // For non-install subcommands (e.g. `npm test`), allow even with full path unless it's an install.
    if (!sub) {
      continue;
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
  const alreadyProtected = isCommandAlreadyPrependingSafeChain(command);

  analyzeSegmentsRecursive(command, segments, invocations, tamperingReasons, 0);

  // If the command itself already prepends Safe Chain shims + bin (our own idempotent wrapper),
  // don't flag our own `Remove-Item Function:\...` / `unset -f ...` anti-double-wrap prefix as tampering.
  const filteredTampering = alreadyProtected
    ? tamperingReasons.filter((r) => !r.includes("shell wrapper"))
    : tamperingReasons;

  return {
    segments,
    invocations,
    tamperingReasons: filteredTampering,
    alreadyProtected,
  };
}
