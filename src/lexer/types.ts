/** What reading a command line gives. */

export type Dialect = "bash" | "powershell" | "cmd";

export interface Word {
  /** Text exactly as written. */
  raw: string;
  /** Text after quote and escape removal. Expansions are left as written. */
  text: string;
  /** Some part was quoted or escaped. */
  quoted: boolean;
  /** Holds an expansion whose value cannot be known here (`$x`, `$(...)`, `%x%`). */
  dynamic: boolean;
  /** Holds an unquoted glob (`*`, `?`, `[`) or brace expansion (`{a,b}`). */
  glob: boolean;
}

export interface Redirect {
  op: string;
  target: Word;
  /** Writes to something other than another descriptor or the null device. */
  writesFile: boolean;
}

/** One command, up to the next operator. */
export interface Segment {
  raw: string;
  words: Word[];
  redirects: Redirect[];
  /** Operator before this segment. */
  precedingOperator: string;
  /** Text fed to stdin by a heredoc or here-string. */
  stdin: string[];
  /** Commands in `$(...)`, backticks, `<(...)` or PowerShell subexpressions of this segment. */
  substitutions: string[];
  /** Variables assigned by this statement (PowerShell `$x = ...`). */
  assigns: string[];
  /** PowerShell `& (...)` or `. (...)`: the program name is computed. */
  dynamicCall: boolean;
  /** PowerShell `&` or `.` before the program. Without it a string or variable is only a value. */
  called: boolean;
}

export interface LexResult {
  segments: Segment[];
  /** Names defined as shell functions. */
  functions: string[];
  problems: string[];
}
