/**
 * Decides what a command line would do: which package manager calls it contains, whether something
 * hides one, whether it tampers with protected files, and whether it is a plain install and nothing else.
 *
 * Start reading at `parser/analyzer.ts`, which walks through the command. It asks:
 * - `program-call.ts`       which program a segment starts, after `sudo`, `env A=1` and the like
 * - `tampering.ts`          whether it switches Safe Chain or this guard off
 * - `protected-files.ts`    whether it changes a protected file
 * - `shells.ts`             which script a nested shell runs
 * - `interpreters.ts`       which package manager Python or Node start
 * - `hidden-installs.ts`    whether an unknown program hides an install
 * - `package-managers.ts`   whether a package manager fetches something
 * - `invocations.ts`        whether an install goes around Safe Chain
 */
import { lex } from "./lexer.ts";
import { type AnalyzeContext, Analyzer } from "./parser/analyzer.ts";
import { Findings } from "./parser/findings.ts";
import type { CommandAnalysis, ShellFlavor } from "./types.ts";

export type { AnalyzeContext } from "./parser/analyzer.ts";
export { extractRawBinaryName, normalizeExecutableName } from "./parser/names.ts";

/** Longer commands are refused: reading them must never take longer than the hook timeout. */
export const MAX_COMMAND_LENGTH = 100_000;

export function analyzeCommand(
  command: string,
  shell: ShellFlavor = "bash",
  context: AnalyzeContext = {},
): CommandAnalysis {
  if (command.length > MAX_COMMAND_LENGTH) {
    const findings = new Findings();
    findings.evasions.push(
      `Command is longer than ${MAX_COMMAND_LENGTH} characters and cannot be checked in time.`,
    );
    return findings.toAnalysis();
  }
  return new Analyzer(command, context).analyze(shell);
}

/** Kept for callers that only need words and operators. */
export interface TokenizedSegment {
  raw: string;
  tokens: string[];
  precedingOperator: string;
  /** True when output is redirected to a real file (not `2>&1`, `/dev/null` or `$null`). */
  writesToFile: boolean;
}

export function splitAndTokenize(command: string, shell: ShellFlavor = "bash"): TokenizedSegment[] {
  return lex(command, shell).segments.map((segment) => ({
    raw: segment.raw,
    tokens: segment.words.map((word) => word.text),
    precedingOperator: segment.precedingOperator,
    writesToFile: segment.redirects.some((redirect) => redirect.writesFile),
  }));
}
