/** `cd` and its variants: which folder they go to. */
import type { Dialect } from "../lexer.ts";
import type { ProgramCall } from "./program-call.ts";
import { NAVIGATION, set } from "./programs.ts";

const RETURNS = set("popd pop-location");

/** The folder as it is written, or `back` for an earlier one. Null when the call does not go anywhere. */
export function findFolderChange(call: ProgramCall): string | "back" | null {
  const isBuiltin = call.name === "builtin";
  const name = isBuiltin ? (call.argTexts[0] ?? "") : call.name;
  if (RETURNS.has(name)) return "back";
  if (!NAVIGATION.has(name)) return null;
  const folder = findFolder(isBuiltin ? call.argTexts.slice(1) : call.argTexts, call.dialect);
  if (folder !== undefined) return /^(?:-|[-+]\d+)$/.test(folder) ? "back" : folder;
  if (name === "pushd") return "back"; // it swaps the last two
  return call.dialect === "bash" ? "~" : null;
}

function findFolder(args: string[], dialect: Dialect): string | undefined {
  for (const [at, arg] of args.entries()) {
    const attached = /^-(?:literal)?path:(.+)$/i.exec(arg)?.[1];
    if (attached !== undefined) return attached;
    if (arg === "--") return args[at + 1];
    const isValue = /^-stackname$/i.test(args[at - 1] ?? "");
    const isOption = /^-[a-z]/i.test(arg) || (dialect === "cmd" && /^\/d$/i.test(arg));
    if (!isOption && !isValue) return arg;
  }
  return undefined;
}
