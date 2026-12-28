export type HarnessKind = "antigravity" | "claude" | "codex";

/**
 * - `hybrid`: rewrite installs, and follow the permission mode of the agent.
 * - `safe`: the same, but a person always approves what Safe Chain cannot check in full (`npx`, `uv run`...).
 * - `strict`: never rewrite, only accept installs when PATH is already protected.
 */
export type EnforcementMode = "hybrid" | "safe" | "strict";

export type ShellFlavor = "powershell" | "bash";

export type BypassKind =
  | "absolute_binary_path"
  | "shell_alias_escape"
  | "safe_chain_tampering"
  | "safe_chain_missing"
  | "unshimmed_binary"
  | "evasive_construct";

export interface ParsedSegment {
  /** Raw text of this command segment. */
  raw: string;
  /** Tokenized arguments (quotes stripped, shell operators split). */
  tokens: string[];
  /** Leading env assignments like FOO=bar stripped before executable. */
  envAssignments: string[];
  /** Executable token in command position (or empty if assignment-only). */
  executable: string;
  /** Arguments following the executable token. */
  args: string[];
  /** Operator that preceded this segment (e.g. "|", "&&", ";", or ""). */
  precedingOperator: string;
}

export interface PackageInvocation {
  /** Normalized package manager tool name (e.g. "npm", "pip", "uv"). */
  tool: string;
  /** Exact executable basename resolved on PATH (e.g. "python", "py", "pip3.12", "corepack", "npm"). */
  actualBinary: string;
  /** Raw executable token as written in the command. */
  rawExecutable: string;
  /** Detected package-fetching subcommand (e.g. "install", "add", "dlx"). */
  subcommand: string;
  /** Original segment text. */
  segment: string;
  /** True if invoked via an explicit bypass mechanism (absolute path, \npm, command npm). */
  isExplicitBypass: boolean;
  /** Specific bypass category when isExplicitBypass is true. */
  bypassKind?: BypassKind;
  /** Human-readable detail for the bypass finding. */
  bypassReason?: string;
}

export interface CommandAnalysis {
  /** All parsed command segments (including unwrapped nested shell strings). */
  segments: ParsedSegment[];
  /** Detected package-manager invocations requiring safe-chain coverage. */
  invocations: PackageInvocation[];
  /** Explicit tampering attempts targeting Safe Chain or safe-chain-guard. */
  tamperingReasons: string[];
  /** Unmodeled / evasive shell constructs detected (inverted default). */
  evasionReasons: string[];
  /** What the person approving the command should know. */
  warnings: string[];
  /** True ONLY when EVERY segment is a pure package install or safe `cd`. */
  isPurePackageCommand: boolean;
  /** True when all non-PM segments are strictly safe read-only output pipe sinks (M1). */
  isPureWithSafeOutputPipe: boolean;
  /** A plain install from the default registry: Safe Chain checks all of it, and nothing else runs. */
  isSimpleInstall: boolean;
  /** Starts a shell or REPL that later takes input no hook can see (Codex `write_stdin`). */
  opensInteractiveShell: boolean;
  /** True if command nesting exceeded MAX_DEPTH (fail-closed signal). */
  depthExceeded: boolean;
}

export interface SafeChainInstallInfo {
  /** Whether ~/.safe-chain/bin/safe-chain(.exe) exists. */
  hasBinary: boolean;
  /** Whether ~/.safe-chain/shims exists and contains shim files. */
  hasShims: boolean;
  /** Absolute path to the safe-chain bin directory. */
  binDir: string;
  /** Absolute path to the safe-chain shims directory. */
  shimsDir: string;
  /** Absolute path to extensionless POSIX shims directory on Windows (for Git Bash / MSYS2, B2). */
  posixShimsDir: string;
  /** Whether extensionless POSIX shims exist in posixShimsDir. */
  hasPosixShims: boolean;
  /** Names present in posixShimsDir. */
  posixShims?: string[];
  /** Absolute path to the safe-chain executable, if found. */
  binaryPath?: string;
  /** Available shim base names (lowercased, without .cmd/.ps1). */
  availableShims: string[];
}

export interface PolicyOptions {
  mode?: EnforcementMode;
  platform?: NodeJS.Platform;
  shell?: ShellFlavor;
  safeChainInfo?: SafeChainInstallInfo;
  /** Whether shims + bin are already verified ahead of real binaries in the current PATH. */
  pathAlreadyProtected?: boolean;
  /** Guard install root directory for self-protection checks. */
  guardRootDir?: string;
  /** Node executable that the hook commands start. */
  nodeExecPath?: string;
  /** User home directory for self-protection checks. */
  homeDir?: string;
  /** Agent working directory from hook payload (H1 relative path resolution). */
  cwd?: string;
  /** Environment PATH override for testing strict mode (M2). */
  envPath?: string;
}

export type PolicyAction = "allow" | "rewrite" | "deny";

export interface PolicyDecision {
  action: PolicyAction;
  reason?: string;
  rewrittenCommand?: string;
  analysis?: CommandAnalysis;
}

export interface ParsedHookInput {
  harness: HarnessKind;
  toolName: string;
  /** Shell command(s) if this is a command-execution tool call (supports batch tools like run_checks). */
  commands: string[];
  /** Single primary command (convenience alias for commands[0] ?? null). */
  command: string | null;
  /** Target file path(s) if this is a file-write/edit tool call. */
  filePaths: string[];
  /** Permission mode the agent runs in, as Claude Code and Codex report it (`default`, `auto`, `bypassPermissions`...). */
  permissionMode?: string;
  /** Agent working directory from hook stdin payload (if provided). */
  cwd?: string;
  /** Original tool_input object for Claude Code / Codex updatedInput preservation. */
  rawToolInput?: Record<string, unknown>;
  /** Original toolCall.args object for Antigravity. */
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
