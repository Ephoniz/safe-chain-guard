import type { Heredoc, Reader } from "./reader.ts";

/**
 * `<<E`, `<<-E`, `<<'E F'`. The text of the heredoc starts on the next line and ends with a line `E`.
 * Any other way to write the end mark is refused: shells do not agree on `<<$'E'`, `<<"a\b"` and the
 * like, and with another end mark than theirs, what they run looks like text.
 */
const HEREDOC =
  /<<(-?)[ \t]*(?:(["'])([^"'\\$`\t\r\n]*)\2|(\\?)([^\s"'\\$`;&|<>(){}]+))(?=[ \t\r\n;&|<>()]|$)/y;

/** Reads `<<E`. The body comes later, but from here on the command has input. */
export function takeHeredocStart(reader: Reader): void {
  const start = reader.match(HEREDOC);
  if (!start) {
    reader.problems.push("unreadable heredoc");
    reader.skip(2);
    return;
  }
  const [all, dash, , quoted, backslash, plain] = start;
  const { stdin } = reader.segment;
  stdin.push("");
  reader.skip(all.length);
  reader.heredocs.push({
    delimiter: quoted ?? plain ?? "",
    windowsLines: reader.char === "\r",
    stripTabs: dash === "-",
    expands: plain !== undefined && backslash === "",
    stdin,
  });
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

function takeBody(reader: Reader, heredoc: Heredoc): string {
  const { delimiter, windowsLines, stripTabs, expands } = heredoc;
  let body = "";
  let continues = false;
  let joined = "";
  while (!reader.atEnd) {
    const written = takeLine(reader);
    const line = stripTabs ? written.replace(/^\t+/, "") : written;
    const text = line.replace(/\r$/, "");
    const ends = text === delimiter;
    if (ends && (line !== text) !== windowsLines) {
      reader.problems.push("a heredoc with two kinds of newline ends elsewhere in the shell");
    }
    // After a backslash, bash looks for the end mark in the joined lines, and dash in each of them
    joined = continues ? joined + text : text;
    if (continues && (ends || joined === delimiter)) {
      reader.problems.push("a backslash before the end of a heredoc is read in two ways");
    }
    if (ends) return body;
    body += `${text}\n`;
    continues = expands && line.endsWith("\\");
    joined = joined.slice(0, -1).slice(0, delimiter.length + 1);
  }
  reader.problems.push("unterminated heredoc");
  return body;
}

function takeLine(reader: Reader): string {
  const start = reader.position;
  const end = reader.source.indexOf("\n", start);
  reader.skipTo(end < 0 ? reader.source.length : end);
  const line = reader.source.slice(start, reader.position);
  reader.skip(1);
  return line;
}
