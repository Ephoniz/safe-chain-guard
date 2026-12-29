import os from "node:os";
import { inferShellFlavor } from "../harnesses.ts";
import { answerAgent, detectSafeChainInstall, evaluateCommand } from "../policy.ts";
import { parseHarness, parseMode, parseShell, positionalArguments, UsageError } from "./arguments.ts";

/** Fields that not every answer has. */
const NOTHING = { reason: null, permission: null, command: null };

/**
 * `safe-chain-guard check`: prints what the guard would answer to an agent, in its default permission
 * mode. Exit code 2 means denied.
 */
export function runCheckCommand(args: string[], guardRootDir: string): void {
  const mode = parseMode(args);
  const harness = parseHarness(args) ?? "antigravity";
  const shell = parseShell(args) ?? inferShellFlavor(harness, process.platform);
  const command = positionalArguments(args).join(" ");
  if (!command) {
    throw new UsageError(
      'Error: provide a command string to check. Example: safe-chain-guard check "npm install express"',
    );
  }

  const decision = evaluateCommand(command, {
    mode,
    shell,
    safeChainInfo: detectSafeChainInstall(os.homedir(), process.platform),
    guardRootDir,
    nodeExecPath: process.execPath,
  });
  const { analysis } = decision;
  const answer = answerAgent({ harness, toolName: "" }, decision, mode);
  const { reason, permission, command: rewrittenCommand } = { ...NOTHING, ...answer };
  const report = {
    command,
    harness,
    mode,
    shell,
    action: answer.action === "pass" ? "allow" : answer.action,
    permission,
    reason,
    rewrittenCommand,
    installsAlone: analysis?.installsAlone ?? false,
    isPlainInstall: analysis?.isPlainInstall ?? false,
    invocations: analysis?.invocations ?? [],
    tamperingReasons: analysis?.tamperingReasons ?? [],
    evasionReasons: analysis?.evasionReasons ?? [],
  };
  console.log(JSON.stringify(report, null, 2));
  if (answer.action === "deny") process.exitCode = 2;
}
