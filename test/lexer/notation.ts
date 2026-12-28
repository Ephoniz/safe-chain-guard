import { type Dialect, lex } from "../../src/lexer.ts";

/** A line, and how a shell must read it. */
export type Reading = [line: string, reading: string];

/**
 * How each shell reads a line, in short form. `[word]` may be followed by q (quoted), d (holds a
 * variable or a substitution) and g (wildcard). `>f!` writes a file, `<"x"` is input text, `$<x>` a
 * command inside the line, `(&&)` the operator before a command, `a=` a PowerShell assignment, `&` its
 * call operator, `fn:` a function and `?` a problem.
 */
export function show(source: string, dialect: Dialect): string {
  const result = lex(source, dialect);
  const segments = result.segments.map((s) =>
    [
      s.precedingOperator && `(${JSON.stringify(s.precedingOperator).slice(1, -1)})`,
      s.assigns.length > 0 && `${s.assigns.join(",")}=`,
      s.called && (s.dynamicCall ? "&()" : "&"),
      ...s.words.map((w) => `[${w.text}]${w.quoted ? "q" : ""}${w.dynamic ? "d" : ""}${w.glob ? "g" : ""}`),
      ...s.redirects.map((r) => `${r.op}${r.target.text}${r.writesFile ? "!" : ""}`),
      ...s.stdin.map((x) => `<${JSON.stringify(x)}`),
      ...s.substitutions.map((x) => `$<${x}>`),
    ]
      .filter(Boolean)
      .join(" "),
  );
  return (
    segments.join(" / ") +
    (result.functions.length > 0 ? ` fn:${result.functions}` : "") +
    (result.problems.length > 0 ? ` ?${result.problems.join(";")}` : "")
  );
}

/** Reads the lines again, to compare the result with the expected readings. */
export const readAll = (readings: Reading[], dialect: Dialect): Reading[] =>
  readings.map(([line]) => [line, show(line, dialect)]);
