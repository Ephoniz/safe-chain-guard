const ESCAPE =
  /\\(x\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{1,2}|u[0-9a-fA-F]{1,4}|U[0-9a-fA-F]{1,8}|[0-7]{1,3}|[\s\S])/g;
const CONTROL_CHARACTERS: Record<string, string> = { n: "\n", t: "\t", r: "\r", v: "\v", f: "\f" };

/** Text of a bash `$'...'`: `\x6e`, `\x{6e}`, `\u006e` and `\156` are all `n`. */
export function decodeAnsiC(body: string): string {
  return body.replace(ESCAPE, (_all, code: string) => {
    if (/^[xuU]./.test(code)) {
      const codePoint = Number.parseInt(code.replace(/^.\{?/, ""), 16);
      return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : "";
    }
    if (/^[0-7]/.test(code)) return String.fromCharCode(Number.parseInt(code, 8) & 0xff);
    return CONTROL_CHARACTERS[code] ?? code;
  });
}
