export type HarnessKind = "antigravity" | "claude" | "codex";

/**
 * - `hybrid`: rewrite installs, and follow the permission mode of the agent.
 * - `safe`: the same, but a person always approves what Safe Chain cannot check in full (`npx`, `uv run`...).
 * - `strict`: never rewrite, only accept installs when PATH is already protected.
 */
export type EnforcementMode = "hybrid" | "safe" | "strict";

/** How the command must be read and wrapped. */
export type ShellFlavor = "powershell" | "bash";

/** One command of a line. `a && b | c` has three. */
export interface ParsedSegment {
  /** Raw text of this command segment. */
  raw: string;
  /** The words, without their quotes. */
  tokens: string[];
  /** Variables set only for this command: the `FOO=bar` in `FOO=bar npm test`. */
  envAssignments: string[];
  /** The program as written, or empty when the segment only sets variables. */
  program: string;
  args: string[];
  /** What stands between this segment and the one before it: `|`, `&&`, `;`, or empty. */
  precedingOperator: string;
}

/** A package manager call that fetches packages. */
export type PackageInvocation = {
  /** The package manager that ends up doing the work: `npm`, `pip`, `uv`. */
  tool: string;
  /** The program that is looked up on PATH, which can be another one: `python`, `py`, `corepack`. */
  program: string;
  /** That program as the command has it: `/usr/bin/npm`. */
  written: string;
  /** What makes it an install: `add`, `dlx`, `audit fix`. */
  subcommand: string;
  /** The text of the whole segment. */
  segment: string;
} & (
  | { isExplicitBypass: false; bypassReason?: undefined }
  /** Written so that the shims cannot catch it: `/usr/bin/npm`, `\npm`, `command npm`. */
  | { isExplicitBypass: true; bypassReason: string }
);

/** What the parser found in a command. */
export interface CommandAnalysis {
  /** Every command in the line, also those inside `bash -c "..."`. */
  segments: ParsedSegment[];
  /** The installs. Safe Chain has to see each of them. */
  invocations: PackageInvocation[];
  /** Attempts to change Safe Chain, the hooks or the registry settings. */
  tamperingReasons: string[];
  /** What could hide an install from us. A construct that we cannot read counts as one. */
  evasionReasons: string[];
  /** What the person approving the command should know. */
  warnings: string[];
  /** Nothing else runs next to the installs, apart from `cd` and filters such as `| tail -5`. */
  installsAlone: boolean;
  /** The same, and Safe Chain checks all of it: the usual registry, and no unusual options. */
  isPlainInstall: boolean;
  /** Starts a shell or REPL that later takes input no hook can see (Codex `write_stdin`). */
  opensInteractiveShell: boolean;
}

/** What there is of Safe Chain on this computer. */
export interface SafeChainInstallInfo {
  /** There is a `safe-chain` program in `binDir`. */
  hasBinary: boolean;
  /** There are shims in `shimsDir`. */
  hasShims: boolean;
  /** `~/.safe-chain/bin` */
  binDir: string;
  /** `~/.safe-chain/shims` */
  shimsDir: string;
  /** `~/.safe-chain/posix-shims`: the shims that Git Bash uses on Windows, made by this guard. */
  posixShimsDir: string;
  hasPosixShims: boolean;
  /** The tools in `posixShimsDir`. */
  posixShims?: string[];
  /** The `safe-chain` program, when there is one. */
  binaryPath?: string;
  /** The tools in `shimsDir`, in lower case and without `.cmd` or `.ps1`. */
  availableShims: string[];
}

export interface PolicyOptions {
  mode?: EnforcementMode;
  platform?: NodeJS.Platform;
  shell?: ShellFlavor;
  /** Found on disk when it is not given. */
  safeChainInfo?: SafeChainInstallInfo;
  /** Skip the check of PATH: the caller knows whether the shims come first. */
  pathAlreadyProtected?: boolean;
  /** Folder of this guard, which agents may not change. */
  guardRootDir?: string;
  /** The Node.js that runs the hooks, which agents may not replace. */
  nodeExecPath?: string;
  homeDir?: string;
  /** Folder where the agent works. Relative paths start there. */
  cwd?: string;
  /** PATH to check in strict mode, instead of the one of this process. */
  envPath?: string;
}

export type PolicyDecision = { analysis?: CommandAnalysis } & (
  | { action: "allow"; reason?: undefined; rewrittenCommand?: undefined }
  /** `reason` is the explanation for the agent and the user. */
  | { action: "deny"; reason: string; rewrittenCommand?: undefined }
  | { action: "rewrite"; reason: string; rewrittenCommand: string }
);

/** One tool call of an agent, in the same form for the three agents. */
export interface ParsedHookInput {
  harness: HarnessKind;
  toolName: string;
  /** The shell commands of this call. Batch tools send more than one. */
  commands: string[];
  /** The first of `commands`. */
  command: string | null;
  /** The files that this call writes. */
  filePaths: string[];
  /** `default`, `auto`, `bypassPermissions`... as Claude Code and Codex report it. */
  permissionMode?: string;
  /** Folder where the agent works. */
  cwd?: string;
  /** The whole input of the tool in Claude Code or Codex. A rewrite has to send all of it back. */
  rawToolInput?: Record<string, unknown>;
  /** The same for Antigravity. */
  rawArgs?: Record<string, unknown>;
}

export interface DoctorCheckResult {
  name: string;
  status: "pass" | "warn" | "fail";
  summary: string;
  detail?: string;
  remediation?: string;
}

export interface DoctorReport {
  platform: NodeJS.Platform;
  safeChain: SafeChainInstallInfo;
  checks: DoctorCheckResult[];
  healthy: boolean;
}
