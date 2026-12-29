import type { Reader, Shell } from "./reader.ts";

/** cmd.exe. A caret escapes, single quotes and `#` are plain letters, and there are no substitutions. */
export const cmd: Shell = {
  rules: [newline, separator, variable, doubleQuotes, caret, echoOff, redirection, operator],
  nullDevice: "nul",
};

function newline(reader: Reader): boolean {
  if (reader.char !== "\n" && reader.char !== "\r") return false;
  reader.takeOperator("\n");
  return true;
}

/** Commas, semicolons and equals signs separate arguments, but `a=b` is one word here. */
function separator(reader: Reader): boolean {
  const separates = " \t,;".includes(reader.char) || (reader.char === "=" && !reader.inWord);
  if (!separates) return false;
  reader.endWord();
  reader.skip(1);
  return true;
}

const VARIABLE = /([%!])[^%!\s]{1,120}\1|%%?[~\w*]/y;

/** `%PATH%`, `!PATH!`, and in batch files `%1`, `%~dp0` and `%%i`. */
function variable(reader: Reader): boolean {
  const found = reader.match(VARIABLE);
  if (!found) return false;
  reader.word.dynamic = true;
  reader.take(found[0].length);
  return true;
}

/** `"..."`: only variables are special. The end of the line closes an open quote. */
function doubleQuotes(reader: Reader): boolean {
  if (reader.char !== '"') return false;
  reader.word.quoted = true;
  reader.take(1, "");
  while (!reader.atEnd && !/[\n\r]/.test(reader.char)) {
    if (reader.lookingAt('"')) {
      reader.skip(1);
      return true;
    }
    if (!variable(reader)) reader.take(1);
  }
  return true;
}

/** `^&` is a literal `&`. A caret at the end of a line continues it. */
function caret(reader: Reader): boolean {
  if (reader.char !== "^") return false;
  if (reader.next === "\n") {
    reader.skip(2);
  } else if (reader.next === "\r") {
    reader.skip(reader.lookingAt("^\r\n") ? 3 : 2);
  } else {
    reader.word.quoted = true;
    reader.take(2, reader.next);
  }
  return true;
}

/** `@npm install x` does not print the command. */
function echoOff(reader: Reader): boolean {
  if (reader.char !== "@" || reader.inWord) return false;
  reader.skip(1);
  return true;
}

/** `>f`, `2>f` and `2>&1`. */
function redirection(reader: Reader): boolean {
  if (reader.char !== "<" && reader.char !== ">") return false;
  reader.endWordBeforeRedirect(/^\d$/);
  const op = reader.lookingAt(">>") ? ">>" : reader.char;
  reader.skip(op.length);
  const copiesStream = reader.lookingAt("&");
  if (copiesStream) reader.skip(1);
  reader.startRedirect({ op, writes: op !== "<", copiesStream });
  return true;
}

const OPERATOR = /&&|\|\||[&|()]/y;

function operator(reader: Reader): boolean {
  const found = reader.match(OPERATOR);
  if (!found) return false;
  reader.takeOperator(found[0]);
  return true;
}
