import { type Reader, readCommandLine, type Shell } from "./reader.ts";

/** Index after the quoted text or escaped character at `index`, or `index` itself if there is none. */
export type SkipQuoted = (source: string, index: number) => number;

/** Index of the parenthesis that closes the one at `open`, or the length of the source. */
export function findClosingParen(source: string, open: number, skipQuoted: SkipQuoted): number {
  let depth = 0;
  let index = open;
  while (index < source.length) {
    const afterQuoted = skipQuoted(source, index);
    if (afterQuoted > index) {
      index = afterQuoted;
      continue;
    }
    const char = source[index];
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (depth === 0) return index;
    index++;
  }
  return source.length;
}

/**
 * `$(...)`, `<(...)` or `>(...)`, with the reader on the first character. The command inside is kept
 * to be checked on its own, and the word it is part of can have any value.
 */
export function takeSubstitution(reader: Reader, skipQuoted: SkipQuoted): void {
  const { source } = reader;
  const open = reader.position + 1;
  const close = findClosingParen(source, open, skipQuoted);
  if (close === source.length) reader.problems.push("unterminated ( )");
  reader.segment.substitutions.push(source.slice(open + 1, close));
  reader.word.dynamic = true;
  reader.takeTo(close + 1);
}

/** The commands in every `$(...)` of a text. */
export function findSubstitutions(text: string, shell: Shell): string[] {
  return readCommandLine(text, shell).segments.flatMap((segment) => segment.substitutions);
}
