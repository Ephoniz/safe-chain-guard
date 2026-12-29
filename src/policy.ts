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
import { detectSafeChainInstall, isGitBash, safeChainRootOf, shimsFor } from "./policy/install.ts";
import {
  buildPrefixAfterActivation,
  buildSafeChainPrefix,
  stripExactSafeChainPrefix,
} from "./policy/path-prefix.ts";
import { isCurrentPathProtected } from "./policy/strict-path.ts";
import { activatesVirtualenv, leadingActivation } from "./policy/virtualenv.ts";
import { classifyPath, PROTECTED_LABEL, withThisComputer } from "./protected.ts";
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
  stripExactSafeChainPrefix,
  toPosixPath,
} from "./policy/path-prefix.ts";
export { isCurrentPathProtected } from "./policy/strict-path.ts";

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
  const setup = readSetup(options);
  const { activation, rest, isWrapped } = takeApart(command, setup);
  const analysis = analyze(rest, setup);
  // A `cd` before the activation counts for the rest: `cd ~ && . venv/bin/activate && rm .npmrc`
  const whole = activation ? analyze(activation + rest, setup) : analysis;
  const forbidden = forbiddenCommand(whole);
  if (forbidden) return { action: "deny", reason: forbidden, analysis: whole };
  if (analysis.invocations.length === 0) return { action: "allow", analysis };
  return evaluateInstall(rest, isWrapped, analysis, { ...setup, activation });
}

/**
 * Takes off the activation of a virtualenv, because the shims go on PATH after it. A command that we
 * rewrote before comes back with our prefix still on it: that goes too.
 */
function takeApart(
  command: string,
  { info, shell, platform }: Setup,
): { activation: string; rest: string; isWrapped: boolean } {
  let activation = "";
  let rest = command;
  for (;;) {
    const unwrapped = stripExactSafeChainPrefix(rest, info, shell, platform);
    const isWrapped = unwrapped !== null;
    rest = unwrapped ?? rest;
    const next = leadingActivation(rest, shell);
    if (!next) return { activation, rest, isWrapped };
    activation += next;
    rest = rest.slice(next.length);
  }
}

/** For a command that installs: stop it, let it run as it is, or put the shims first on PATH. */
function evaluateInstall(
  command: string,
  isWrapped: boolean,
  analysis: CommandAnalysis,
  setup: Setup,
): PolicyDecision {
  const { mode, platform, shell, info } = setup;
  const deny = (reason: string): PolicyDecision => ({ action: "deny", reason, analysis });

  const notCovered =
    explicitBypass(analysis) ??
    missingSafeChain(analysis, info) ??
    missingShim(analysis, info) ??
    (isGitBash(platform, shell) ? missingGitBashShim(analysis, info) : null);
  if (notCovered) return deny(notCovered);

  const programs = [...new Set(analysis.invocations.map(({ program }) => program))];
  const installs = analysis.invocations.map(({ tool, subcommand }) => `${tool} ${subcommand}`);
  const summary = [...new Set(installs)].join(", ");
  const shimsComeFirst = (isWrapped || isPathReady(programs, setup)) && !activatesVirtualenv(analysis);
  if (mode === "strict" && !shimsComeFirst) {
    return deny(unprotectedPath(summary, shimsFor(info, platform, shell).folder, info));
  }
  // Any other command in the line could move the shims (`hash -p`, `printf -v PATH`, a sourced file)
  if (!analysis.installsAlone) return deny(COMPOUND_REASON);
  return shimsComeFirst
    ? { action: "allow", analysis }
    : rewriteInstall(command, programs, summary, analysis, setup);
}

function rewriteInstall(
  command: string,
  programs: string[],
  summary: string,
  analysis: CommandAnalysis,
  { info, shell, platform, activation }: Setup,
): PolicyDecision {
  const notes = analysis.warnings.map((warning) => ` Note: ${warning}`).join("");
  const buildPrefix = activation ? buildPrefixAfterActivation : buildSafeChainPrefix;
  return {
    action: "rewrite",
    reason: `[safe-chain-guard] Prepended Aikido Safe Chain shims & bin to PATH for: ${summary}.${notes}`,
    rewrittenCommand: activation + buildPrefix(info, shell, programs, platform) + command,
    // The activation is a script in the workspace, and Safe Chain does not check it
    analysis: activation ? { ...analysis, isPlainInstall: false } : analysis,
  };
}

function analyze(command: string, { info, platform, shell, options }: Setup): CommandAnalysis {
  const safeChainRoot = safeChainRootOf(info, platform);
  return analyzeCommand(command, shell, { ...options, ...info, platform, safeChainRoot });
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
  const { safeChainInfo, platform = process.platform } = options;
  const safeChainRoot = safeChainInfo && safeChainRootOf(safeChainInfo, platform);
  const context = withThisComputer({ ...options, safeChainRoot });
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
