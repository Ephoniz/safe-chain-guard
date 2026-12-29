import { Reader, type Rule } from "./reader.ts";

/**
 * `$(...)`, `<(...)` or `>(...)`, with the reader on the first character. The commands inside are kept
 * to be checked on their own, and the word they are part of can have any value.
 *
 * Only the shell's own rules can tell where they end: a `)` can be in quotes, in a comment or in a
 * heredoc. So they are read here too, and the reader that did it is returned.
 */
export function takeSubstitution(reader: Reader): Reader {
  const start = reader.position + 2;
  const inside = new Reader(reader.source, reader.shell, start);
  while (!inside.atEnd && (inside.char !== ")" || inside.openParens > 0)) {
    inside.readWith(reader.shell.rules);
  }
  const end = inside.position;
  reader.problems.push(...(inside.atEnd ? ["unterminated ( )"] : inside.problems));
  inside.endSegment("");

  reader.segment.substitutions.push(reader.source.slice(start, end));
  reader.word.dynamic = true;
  reader.takeTo(end + 1);
  return inside;
}

/** The commands in a text of which only the parts that `rules` know are special, such as a heredoc. */
export function findSubstitutions(text: string, reader: Reader, rules: Rule[]): string[] {
  const inside = new Reader(text, reader.shell);
  while (!inside.atEnd) inside.readWith(rules);
  reader.problems.push(...inside.problems);
  return inside.segment.substitutions;
}
