import type { CommandAnalysis, PackageInvocation, SafeChainInstallInfo } from "../types.ts";

/**
 * Reasons to stop an install that Safe Chain would not see. Each function looks at one of them and
 * returns the message for the agent, or null when there is nothing wrong.
 *
 * Other reasons are found elsewhere: tampering and commands that cannot be read in `parser/`, limits
 * of one agent in `agent-answer.ts`, and file edits in `evaluateFileWrite`.
 */

export const COMPOUND_REASON =
  "[safe-chain-guard] Blocked compound command mixing a package install with non-package-manager commands. " +
  "Run the package installation as its own command so safe-chain-guard can wrap it " +
  "without altering permissions on other commands.";

/** What the parser found: a change to Safe Chain, hooks or registries, or text that it cannot read. */
export function forbiddenCommand(analysis: CommandAnalysis): string | null {
  const [tampering] = analysis.tamperingReasons;
  if (tampering !== undefined) return `[safe-chain-guard] Blocked: ${tampering}`;
  const [evasion] = analysis.evasionReasons;
  if (evasion !== undefined) return `[safe-chain-guard] Blocked evasive/unmodeled construct: ${evasion}`;
  return null;
}

/** It starts a package manager in a way that the shims cannot catch, such as by its full path. */
export function explicitBypass({ invocations }: CommandAnalysis): string | null {
  const bypass = invocations.find((invocation) => invocation.isExplicitBypass);
  if (!bypass) return null;
  return (
    `[safe-chain-guard] Blocked explicit Safe Chain bypass: ${bypass.bypassReason} ` +
    `Invoke '${bypass.tool}' by bare command name so Aikido Safe Chain can inspect the package.`
  );
}

export function missingSafeChain(
  { invocations: [install] }: CommandAnalysis,
  info: SafeChainInstallInfo,
): string | null {
  const missing = [
    ...(info.hasBinary ? [] : [`binary (${info.binDir})`]),
    ...(info.hasShims ? [] : [`shims (${info.shimsDir})`]),
  ];
  if (!install || missing.length === 0) return null;
  return (
    `[safe-chain-guard] Blocked package install ('${install.tool} ${install.subcommand}'): ` +
    `Aikido Safe Chain ${missing.join(" and ")} not found. ` +
    `Install Safe Chain and run 'safe-chain setup-ci' (then verify with 'safe-chain-guard doctor').`
  );
}

/** The first program that has no shim in a list. */
function findUnshimmed({ invocations }: CommandAnalysis, shims: string[]): PackageInvocation | undefined {
  return invocations.find((invocation) => !shims.includes(invocation.actualBinary.toLowerCase()));
}

/** It starts a program that Safe Chain does not cover, such as `pip3.12`. */
export function missingShim(analysis: CommandAnalysis, info: SafeChainInstallInfo): string | null {
  const unshimmed = findUnshimmed(analysis, info.availableShims);
  if (!unshimmed) return null;
  const { actualBinary, segment, tool } = unshimmed;
  return (
    `[safe-chain-guard] Blocked unshimmed binary '${actualBinary}' ('${segment}'): ` +
    `Aikido Safe Chain has no shim for '${actualBinary}' in ${info.shimsDir}. ` +
    `Use a shimmed binary (${info.availableShims.join(", ")}) or invoke 'safe-chain ${tool} ...' directly.`
  );
}

/** The same for the shims that Git Bash uses on Windows. */
export function missingGitBashShim(analysis: CommandAnalysis, info: SafeChainInstallInfo): string | null {
  if (!info.hasPosixShims) {
    return (
      `[safe-chain-guard] Blocked on Windows Git Bash: extensionless POSIX shims not found ` +
      `in '${info.posixShimsDir}' (Git Bash ignores Windows .cmd shims). ` +
      `Run 'safe-chain-guard install --claude' to generate POSIX shims.`
    );
  }
  const unshimmed = findUnshimmed(analysis, info.posixShims ?? info.availableShims);
  if (!unshimmed) return null;
  return (
    `[safe-chain-guard] Blocked on Windows Git Bash: no POSIX shim for '${unshimmed.actualBinary}' ` +
    `in '${info.posixShimsDir}'. ` +
    `Run 'safe-chain-guard install --claude' to regenerate the shims.`
  );
}

/** Strict mode never rewrites, so PATH must have the shims first already. */
export function unprotectedPath(installs: string, shimsFolder: string, info: SafeChainInstallInfo): string {
  return (
    `[safe-chain-guard] Strict mode blocked unprotected package command (${installs}). ` +
    `Prepend '${shimsFolder}' and '${info.binDir}' to PATH or run 'safe-chain-guard doctor'.`
  );
}
