import type { Heredoc, Reader } from "./reader.ts";

/** `<<E`, `<<-E`, `<<'E F'`. The text of the heredoc starts on the next line and ends with a line `E`. */
const HEREDOC = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s'"\\;&|<>()])+)/;
/** The rest of a longer delimiter is read as an argument. */
const LONGEST_HEREDOC_START = 300;

/** Reads `<<E`. The body comes later, but from here on the command has input. */
export function takeHeredocStart(reader: Reader): void {
  const start = reader.source.slice(reader.position, reader.position + LONGEST_HEREDOC_START);
  const [all, dash, delimiter] = HEREDOC.exec(start) ?? [];
  if (all === undefined || delimiter === undefined) {
    reader.problems.push("unreadable heredoc");
    reader.skip(2);
    return;
  }
  const { stdin } = reader.segment;
  stdin.push("");
  reader.heredocs.push({
    delimiter: delimiter.replace(/\\(.)|['"]/g, "$1"),
    stripTabs: dash === "-",
    expands: !/['"\\]/.test(delimiter),
    stdin,
  });
  reader.skip(all.length);
}

/**
 * Reads the bodies of the heredocs that the last line announced, in that order. Returns the ones in
 * which the shell looks for `$(...)` and backticks.
 */
export function takeHeredocBodies(reader: Reader): string[] {
  const expanded: string[] = [];
  for (const heredoc of reader.heredocs) {
    const body = takeBody(reader, heredoc);
    heredoc.stdin.push(body);
    if (heredoc.expands && /[$`]/.test(body)) expanded.push(body);
  }
  reader.heredocs = [];
  return expanded;
}

function takeBody(reader: Reader, { delimiter, stripTabs }: Heredoc): string {
  let body = "";
  while (!reader.atEnd) {
    const line = takeLine(reader);
    const content = stripTabs ? line.replace(/^\t+/, "") : line;
    if (content === delimiter) return body;
    body += `${content}\n`;
  }
  reader.problems.push("unterminated heredoc");
  return body;
}

function takeLine(reader: Reader): string {
  const start = reader.position;
  reader.skipToLineEnd();
  const line = reader.source.slice(start, reader.position);
  reader.skip(1);
  return line.replace(/\r$/, "");
}
