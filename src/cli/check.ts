import os from "node:os";
import { inferShellFlavor } from "../harnesses.ts";
import { detectSafeChainInstall, evaluateCommand } from "../policy.ts";
import { parseHarness, parseMode, parseShell, positionalArguments, UsageError } from "./arguments.ts";

/** `safe-chain-guard check`: prints what the guard would do with a command. Exit code 2 means denied. */
export function runCheckCommand(args: string[], guardRootDir: string): void {
  const mode = parseMode(args);
  const shell = parseShell(args) ?? inferShellFlavor(parseHarness(args) ?? "antigravity", process.platform);
  const command = positionalArguments(args).join(" ");
  if (!command) {
    throw new UsageError(
      'Error: provide a command string to check. Example: safe-chain-guard check "npm install express"',
    );
  }

  const { action, reason, rewrittenCommand, analysis } = evaluateCommand(command, {
    mode,
    shell,
    safeChainInfo: detectSafeChainInstall(os.homedir(), process.platform),
    guardRootDir,
    nodeExecPath: process.execPath,
  });
  const report = {
    command,
    mode,
    shell,
    action,
    reason: reason ?? null,
    rewrittenCommand: rewrittenCommand ?? null,
    isPurePackageCommand: analysis?.isPurePackageCommand ?? false,
    isPureWithSafeOutputPipe: analysis?.isPureWithSafeOutputPipe ?? false,
    isSimpleInstall: analysis?.isSimpleInstall ?? false,
    invocations: analysis?.invocations ?? [],
    tamperingReasons: analysis?.tamperingReasons ?? [],
    evasionReasons: analysis?.evasionReasons ?? [],
  };
  console.log(JSON.stringify(report, null, 2));
  if (action === "deny") process.exitCode = 2;
}
