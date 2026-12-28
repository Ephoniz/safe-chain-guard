/** Scripts in the arguments of a program: `bash -c 'rm x'`, `timeout 5 bash -c 'rm x'`, `watch 'rm x'`. */
import type { Dialect, Word } from "../lexer.ts";
import { launcher } from "./launchers.ts";
import { normalizeExecutableName } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
import { NOT_SEARCHED, SHELLS } from "./programs.ts";
import { findShell, readShellScript } from "./shells.ts";

interface WrappedScript {
  text: string;
  dialect: Dialect;
  /** The arguments that it is made of. */
  words: Word[];
}

export function findWrappedScripts(call: StartedCall): WrappedScript[] {
  const { name, args, dialect } = call;
  if (NOT_SEARCHED.has(name)) return [];
  const scripts = findShellScript([call.program, ...args]);
  if (!launcher(name).runsText) return scripts;
  const commands = args.filter((arg) => /\s/.test(arg.text));
  return [...scripts, ...commands.map((word) => ({ text: word.text, dialect, words: [word] }))];
}

/** The script of the first shell in a row of words. */
function findShellScript(words: Word[]): WrappedScript[] {
  const at = words.findIndex((word) => SHELLS.has(normalizeExecutableName(word.text)));
  const shell = findShell(normalizeExecutableName(words[at]?.text ?? ""), words.slice(at + 1));
  if (!shell) return [];
  const { text, parameters } = readShellScript(shell);
  if (!text) return [];
  return [
    { text, dialect: shell.dialect, words: shell.args.slice(0, shell.args.length - parameters.length) },
  ];
}
