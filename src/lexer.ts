/**
 * Reads a command line the way the shell will: which words, commands, redirections and nested commands
 * it holds.
 *
 * bash, PowerShell and cmd.exe each have their own quotes, escapes and comments, and reading one with
 * the rules of another is how a command hides. So every shell has its own list of rules, in `lexer/`:
 * a file there is complete, even if a few small rules are the same in two of them.
 *
 * What cannot be read for sure is reported in `problems`, so that the caller can refuse it instead of
 * guessing. Very deep nesting throws a RangeError, which the caller also turns into a refusal.
 */
import { bash } from "./lexer/bash.ts";
import { cmd } from "./lexer/cmd.ts";
import { powershell } from "./lexer/powershell.ts";
import { readCommandLine } from "./lexer/reader.ts";
import type { Dialect, LexResult } from "./lexer/types.ts";

export type { Dialect, LexResult, Redirect, Segment, Word } from "./lexer/types.ts";

const SHELLS = { bash, powershell, cmd };

export function lex(source: string, dialect: Dialect): LexResult {
  return readCommandLine(source, SHELLS[dialect]);
}
