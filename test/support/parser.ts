import assert from "node:assert/strict";
import { type Dialect, lex, type Word } from "../../src/lexer.ts";
import { type ProgramCall, readCall } from "../../src/parser/program-call.ts";
import { type AnalyzeContext, analyzeCommand } from "../../src/parser.ts";
import type { CommandAnalysis, ShellFlavor } from "../../src/types.ts";
import { LINUX, OTHER_UNIX, WINDOWS } from "./computers.ts";

/**
 * What the parser finds in a command. Unlike the tests of the final decision, these see each finding on
 * its own, so that one rule of the parser cannot cover for another.
 */

export function analyze(
  command: string,
  shell: ShellFlavor = "bash",
  extra: AnalyzeContext = {},
): CommandAnalysis {
  const computer = shell === "powershell" ? WINDOWS : { ...LINUX, platform: OTHER_UNIX };
  const { platform, homeDir, cwd, guardRootDir, nodeExecPath } = computer;
  const { binDir, shimsDir, posixShimsDir } = computer.safeChainInfo;
  const folders = { homeDir, cwd, guardRootDir, nodeExecPath, binDir, shimsDir, posixShimsDir };
  return analyzeCommand(command, shell, { platform, ...folders, ...extra });
}

/** From the worst to the most harmless one. */
export type Finding =
  /** It changes Safe Chain, a hook, the guard or the registry. */
  | "tamper"
  /** It may hide an install. */
  | "evade"
  /** It installs with a program that is not the shim. */
  | "bypass"
  /** It installs nothing. */
  | "none"
  /** It is an install that Safe Chain checks in full, and nothing else. */
  | "plain"
  /** It only installs. */
  | "install"
  /** It installs, and only shows or saves the output. */
  | "piped"
  /** It installs, and does other things too. */
  | "mixed";

/** The worst thing that the parser finds in a command. */
export function finding(command: string, shell: ShellFlavor = "bash"): Finding {
  const a = analyze(command, shell);
  if (a.tamperingReasons.length > 0) return "tamper";
  if (a.evasionReasons.length > 0) return "evade";
  if (a.invocations.some((i) => i.isExplicitBypass)) return "bypass";
  if (a.invocations.length === 0) return "none";
  if (a.isSimpleInstall) return "plain";
  if (a.isPurePackageCommand) return "install";
  return a.isPureWithSafeOutputPipe ? "piped" : "mixed";
}

/** Every command has this finding. A failure lists the commands with another one. */
export function expectFinding(expected: Finding, commands: string[], shell?: ShellFlavor): void {
  assert.deepEqual(
    commands.map((command) => `${finding(command, shell)}: ${command}`),
    commands.map((command) => `${expected}: ${command}`),
  );
}

/** The folders of Safe Chain, for the parts of the parser that only need those. */
export const SAFE_CHAIN_FOLDERS = {
  homeDir: "/home/pam",
  binDir: "/home/pam/.safe-chain/bin",
  shimsDir: "/home/pam/.safe-chain/shims",
  posixShimsDir: "C:\\Users\\Pam\\.safe-chain\\posix-shims\\",
};

/** The first command of a line, read as a call to a program. */
export function firstCall(command: string, dialect: Dialect = "bash"): ProgramCall {
  const [segment] = lex(command, dialect).segments;
  assert.ok(segment, command);
  return readCall(segment, dialect, SAFE_CHAIN_FOLDERS);
}

export const wordsOf = (command: string): Word[] =>
  lex(command, "bash").segments.flatMap((segment) => segment.words);
