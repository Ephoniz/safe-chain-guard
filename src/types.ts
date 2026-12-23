export type HarnessKind = "antigravity" | "claude" | "codex";

export type EnforcementMode = "hybrid" | "strict";

export type ShellFlavor = "powershell" | "bash";

export type BypassKind =
  | "absolute_binary_path"
  | "shell_alias_escape"
  | "safe_chain_tampering"
  | "safe_chain_missing";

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
}

export interface PackageInvocation {
  /** Normalized package manager tool name (e.g. "npm", "pip", "uv"). */
  tool: string;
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
  /** Explicit tampering attempts targeting safe-chain itself. */
  tamperingReasons: string[];
  /** True if the command already prefixes safe-chain shims + bin or invokes safe-chain directly. */
  alreadyProtected: boolean;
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
}

export type PolicyAction = "allow" | "rewrite" | "deny";

export interface PolicyDecision {
  action: PolicyAction;
  reason?: string;
  rewrittenCommand?: string;
  analysis: CommandAnalysis;
}

export interface ParsedHookInput {
  harness: HarnessKind;
  toolName: string;
  command: string | null;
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
