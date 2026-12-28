/** Scripts in the arguments of a program that is not a shell itself. */
import type { Dialect } from "../lexer.ts";
import { normalizeExecutableName } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
import { NOT_SEARCHED, SHELLS, set } from "./programs.ts";
import { findShell, readShellScript } from "./shells.ts";

/** Launchers that take a whole command as one argument: `watch 'rm x'`. */
const TEXT_RUNNERS = set("watch su script parallel trap tmux screen flock concurrently start-process icm");

interface WrappedScript {
  text: string;
  dialect: Dialect;
}

/** Scripts that a wrapper runs: `timeout 5 bash -c '...'`, `watch '...'`. */
export function findWrappedScripts({ name, args, dialect }: StartedCall): WrappedScript[] {
  if (NOT_SEARCHED.has(name)) return [];
  const scripts: WrappedScript[] = [];
  const at = args.findIndex((arg) => SHELLS.has(normalizeExecutableName(arg.text)));
  const program = args[at];
  const shell = program && findShell(normalizeExecutableName(program.text), args.slice(at + 1));
  const text = shell && readShellScript(shell).text;
  if (shell && text) scripts.push({ text, dialect: shell.dialect });
  if (!TEXT_RUNNERS.has(name)) return scripts;
  const commands = args.filter((arg) => /\s/.test(arg.text)).map((arg) => arg.text);
  return [...scripts, ...commands.map((command) => ({ text: command, dialect }))];
}
