import os from "node:os";
import { analyzeCommand } from "./parser.ts";
import {
  COMPOUND_REASON,
  explicitBypass,
  forbiddenCommand,
  missingGitBashShim,
  missingSafeChain,
  missingShim,
  unprotectedPath,
} from "./policy/denials.ts";
import { ensurePosixShims } from "./policy/git-bash-shims.ts";
import { detectSafeChainInstall, isGitBash, safeChainRootOf, shimsFor } from "./policy/install.ts";
import {
  buildPrefixAfterActivation,
  buildSafeChainPrefix,
  stripExactSafeChainPrefix,
} from "./policy/path-prefix.ts";
import { isCurrentPathProtected } from "./policy/strict-path.ts";
import { activatesVirtualenv, leadingActivation } from "./policy/virtualenv.ts";
import { classifyPath, PROTECTED_LABEL } from "./protected.ts";
import type {
  CommandAnalysis,
  EnforcementMode,
  PolicyDecision,
  PolicyOptions,
  SafeChainInstallInfo,
  ShellFlavor,
} from "./types.ts";

/**
 * Decides what happens to a command or a file edit: allow it, deny it, or rewrite it so that Safe
 * Chain's shims come first on PATH.
 *
 * - `policy/install.ts`: finds Safe Chain on disk.
 * - `policy/denials.ts`: the reasons to stop a command, and their messages.
 * - `policy/path-prefix.ts`: the text put before an install.
 * - `policy/agent-answer.ts`: what the decision means for each agent and mode.
 * - `policy/virtualenv.ts`, `policy/git-bash-shims.ts`, `policy/strict-path.ts`: special cases.
 */
export { type AgentAnswer, answerAgent } from "./policy/agent-answer.ts";
export { COMPOUND_REASON } from "./policy/denials.ts";
export { ensurePosixShims } from "./policy/git-bash-shims.ts";
export { detectSafeChainInstall } from "./policy/install.ts";
export {
  buildSafeChainPrefix,
  prependSafeChainPath,
  stripExactSafeChainPrefix,
  toPosixPath,
} from "./policy/path-prefix.ts";
export { isCurrentPathProtected } from "./policy/strict-path.ts";
export { normalizeTargetFilePath } from "./protected.ts";

/** Everything that the answer depends on, apart from the command. */
interface Setup {
  mode: EnforcementMode;
  platform: NodeJS.Platform;
  shell: ShellFlavor;
  info: SafeChainInstallInfo;
  options: PolicyOptions;
  /** The start of the line that activates a virtualenv, already taken off the command. */
  activation: string;
}

function readSetup(options: PolicyOptions): Setup {
  const platform = options.platform ?? process.platform;
  return {
    mode: options.mode ?? "hybrid",
    platform,
    shell: options.shell ?? (platform === "win32" ? "powershell" : "bash"),
    info: options.safeChainInfo ?? detectSafeChainInstall(options.homeDir ?? os.homedir(), platform),
    options,
    activation: "",
  };
}

export function evaluateCommand(command: string, options: PolicyOptions = {}): PolicyDecision {
  return evaluate(command, readSetup(options));
}

function evaluate(command: string, setup: Setup): PolicyDecision {
  // A command that we rewrote before comes back with the prefix still on it
  const unwrapped = stripExactSafeChainPrefix(command, setup.info, setup.shell, setup.platform);
  const bareCommand = unwrapped ?? command;

  // The shims go on PATH after the activation, not before it: so decide about the rest first
  const activation = leadingActivation(bareCommand, setup.shell);
  if (activation) {
    const rest = bareCommand.slice(activation.length);
    return evaluate(rest, { ...setup, activation: setup.activation + activation });
  }

  const analysis = analyze(bareCommand, setup);
  const forbidden = forbiddenCommand(analysis);
  if (forbidden) return { action: "deny", reason: forbidden, analysis };
  if (analysis.invocations.length === 0) return { action: "allow", analysis };
  return evaluateInstall(bareCommand, unwrapped !== null, analysis, setup);
}

/** For a command that installs: stop it, let it run as it is, or put the shims first on PATH. */
function evaluateInstall(
  command: string,
  isWrapped: boolean,
  analysis: CommandAnalysis,
  setup: Setup,
): PolicyDecision {
  const { mode, platform, shell, activation } = setup;
  const deny = (reason: string): PolicyDecision => ({ action: "deny", reason, analysis });

  const notCovered =
    explicitBypass(analysis) ?? missingSafeChain(analysis, setup.info) ?? missingShim(analysis, setup.info);
  if (notCovered) return deny(notCovered);

  const usesGitBash = isGitBash(platform, shell);
  const info = usesGitBash ? withGitBashShims(setup) : setup.info;
  const notCoveredInGitBash = usesGitBash ? missingGitBashShim(analysis, info) : null;
  if (notCoveredInGitBash) return deny(notCoveredInGitBash);

  const programs = [...new Set(analysis.invocations.map((invocation) => invocation.actualBinary))];
  // Any other command in the line could move the shims (`hash -p`, `printf -v PATH`, a sourced file)
  const isAlone = analysis.isPurePackageCommand || analysis.isPureWithSafeOutputPipe;
  const shimsComeFirst = isWrapped || isPathReady(programs, { ...setup, info });
  if (shimsComeFirst && !activatesVirtualenv(analysis)) {
    return isAlone ? { action: "allow", analysis } : deny(COMPOUND_REASON);
  }

  const installs = analysis.invocations.map(({ tool, subcommand }) => `${tool} ${subcommand}`);
  const summary = [...new Set(installs)].join(", ");
  if (mode === "strict") return deny(unprotectedPath(summary, shimsFor(info, platform, shell).folder, info));
  if (!isAlone) return deny(COMPOUND_REASON);

  const notes = analysis.warnings.map((warning) => ` Note: ${warning}`).join("");
  const reason = `[safe-chain-guard] Prepended Aikido Safe Chain shims & bin to PATH for: ${summary}.${notes}`;
  const buildPrefix = activation ? buildPrefixAfterActivation : buildSafeChainPrefix;
  return {
    action: "rewrite",
    reason,
    rewrittenCommand: activation + buildPrefix(info, shell, programs, platform) + command,
    // The activation is a script in the workspace, and Safe Chain does not check it
    analysis: activation ? { ...analysis, isPurePackageCommand: false, isSimpleInstall: false } : analysis,
  };
}

function analyze(command: string, { info, platform, shell, options }: Setup): CommandAnalysis {
  return analyzeCommand(command, shell, {
    platform,
    homeDir: options.homeDir,
    cwd: options.cwd,
    guardRootDir: options.guardRootDir,
    nodeExecPath: options.nodeExecPath,
    safeChainRoot: safeChainRootOf(info, platform),
    shimsDir: info.shimsDir,
    posixShimsDir: info.posixShimsDir,
    binDir: info.binDir,
  });
}

/**
 * `safe-chain-guard install` makes the shims for Git Bash, and the hook passes what it found on disk in
 * `safeChainInfo`. Only a caller that passes nothing gets missing shims made here.
 */
function withGitBashShims({ info, options }: Setup): SafeChainInstallInfo {
  if (info.hasPosixShims || options.safeChainInfo || !ensurePosixShims(info)) return info;
  return { ...info, hasPosixShims: true, posixShims: info.availableShims };
}

/** Whether PATH has the shims first without our help. Only strict mode looks at it. */
function isPathReady(programs: string[], setup: Setup): boolean {
  const { mode, info, platform, shell, options, activation } = setup;
  if (activation) return false; // the virtualenv is in front of them now
  if (typeof options.pathAlreadyProtected === "boolean") return options.pathAlreadyProtected;
  if (mode !== "strict") return false;
  return isCurrentPathProtected(info, programs, options.envPath ?? process.env.PATH ?? "", platform, shell);
}

/** Edit tools may not change Safe Chain, the hooks of an agent, registry settings or this guard. */
export function evaluateFileWrite(filePaths: string[], options: PolicyOptions = {}): PolicyDecision {
  const platform = options.platform ?? process.platform;
  const context = {
    platform,
    homeDir: options.homeDir ?? os.homedir(),
    cwd: options.cwd,
    guardRootDir: options.guardRootDir,
    nodeExecPath: options.nodeExecPath,
    safeChainRoot: options.safeChainInfo && safeChainRootOf(options.safeChainInfo, platform),
  };
  for (const filePath of filePaths) {
    const hit = classifyPath(filePath, context);
    if (hit?.relation === "inside") {
      return {
        action: "deny",
        reason: `[safe-chain-guard] Blocked write to ${PROTECTED_LABEL[hit.kind]}: '${filePath}'.`,
      };
    }
  }
  return { action: "allow" };
}
