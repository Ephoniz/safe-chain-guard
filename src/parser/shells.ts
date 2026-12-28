/** How each shell takes its script: `bash -c '...'`, `pwsh -Command ...`, `cmd /c ...`. */
import type { Dialect, Word } from "../lexer.ts";
import { POSIX_SHELLS, POWERSHELLS, set } from "./programs.ts";

export interface NestedShell {
  dialect: Dialect;
  args: Word[];
}

export interface ShellScript {
  /** The commands to run, or null when they are not in the arguments. */
  text: string | null;
  /** Arguments of the script itself: `$0`, `$1`... */
  parameters: string[];
  /** The commands are in a file. */
  inFile: boolean;
  /** The commands are in base64. */
  encoded: boolean;
  /** The shell waits for more commands when the script ends. */
  staysOpen: boolean;
}

const NO_SCRIPT: ShellScript = {
  text: null,
  parameters: [],
  inFile: false,
  encoded: false,
  staysOpen: false,
};

export function findShell(name: string, args: Word[]): NestedShell | null {
  if (name === "busybox") {
    // `busybox busybox sh` is `busybox sh`
    const at = args.findIndex((arg) => arg.text !== "busybox");
    return POSIX_SHELLS.has(args[at]?.text ?? "") ? { dialect: "bash", args: args.slice(at + 1) } : null;
  }
  if (POSIX_SHELLS.has(name)) return { dialect: "bash", args };
  // They run a file. But `source <(echo ls)` and `. /dev/stdin <<< ls` have the commands in the same line.
  // `source <(npm completion)` is what the manuals of many programs tell everybody to do
  const isInLine = /^(?:<\((?!.*\bcompletions?\b)|\/dev\/(?:stdin|fd\/0)$)/.test(args[0]?.raw ?? "");
  if ((name === "source" || name === ".") && isInLine) return { dialect: "bash", args };
  if (POWERSHELLS.has(name)) return { dialect: "powershell", args };
  return name === "cmd" ? { dialect: "cmd", args } : null;
}

const SCRIPT_READERS: Record<Dialect, (args: string[]) => ShellScript> = {
  bash: readPosixScript,
  powershell: readPowershellScript,
  cmd: readCmdScript,
};

export function readShellScript({ dialect, args }: NestedShell): ShellScript {
  return SCRIPT_READERS[dialect](args.map((arg) => arg.text));
}

const POSIX_OPTIONS_WITH_VALUE = set("-o -O +o +O --rcfile --init-file");

/** `sh [options] -c [options] script [name [parameters]]` */
function readPosixScript(args: string[]): ShellScript {
  let isCommand = false;
  let at = 0;
  for (; /^[-+]./.test(args[at] ?? ""); at++) {
    const option = args[at] ?? "";
    if (option === "--") break;
    if (POSIX_OPTIONS_WITH_VALUE.has(option)) at++;
    else if (option === "--command" || /^-[a-zA-Z]*c/.test(option)) isCommand = true;
  }
  if (args[at] === "--" || args[at] === "-") at++;
  const [script, ...parameters] = args.slice(at);
  if (!isCommand) return { ...NO_SCRIPT, inFile: script !== undefined };
  return { ...NO_SCRIPT, text: script ?? null, parameters };
}

type PowershellMeaning = "encoded" | "command" | "file" | "stays open" | "takes a value" | "script" | "other";

/** Options as [full name, length of the shortest form, meaning]: `-e` is short for `-EncodedCommand`. */
const POWERSHELL_OPTIONS: Array<[string, number, PowershellMeaning]> = [
  ["-ec", 3, "encoded"],
  ["-encodedcommand", 2, "encoded"],
  ["-encodedarguments", 8, "encoded"],
  ["-cwa", 4, "command"],
  ["-cmd", 4, "command"],
  ["-commandwithargs", 2, "command"],
  ["-file", 2, "file"],
  ["-noexit", 4, "stays open"],
];
/** `-ExecutionPolicy`, `-WindowStyle`, `-InputFormat`, `-Version` and so on, also cut short. */
const POWERSHELL_VALUE_OPTION =
  /^-(?:ex\w*|ep|w|wi\w*|wd|wo\w*|i|in\w*|if|o|ou\w*|of|v\w*|ps\w*|conf\w*|cus\w*|set\w*)$/;

function readPowershellScript(args: string[]): ShellScript {
  let staysOpen = false;
  for (let at = 0; at < args.length; at++) {
    const { meaning, value } = readPowershellArgument(args[at] ?? "");
    const following = (): string => args.slice(at + 1).join(" ");
    switch (meaning) {
      case "encoded":
        return { ...NO_SCRIPT, encoded: true };
      case "file":
        return { ...NO_SCRIPT, inFile: true, staysOpen };
      case "script":
        return { ...NO_SCRIPT, text: args.slice(at).join(" "), staysOpen };
      case "command":
        return { ...NO_SCRIPT, text: value ? `${value} ${following()}` : following(), staysOpen };
      case "stays open":
        staysOpen = true;
        break;
      case "takes a value":
        if (value === undefined) at++;
        break;
    }
  }
  return { ...NO_SCRIPT, staysOpen };
}

/** What one argument says, with the value attached to it: `-Command:ls`. */
function readPowershellArgument(arg: string): { meaning: PowershellMeaning; value?: string } {
  // PowerShell also takes `/` and the long dashes before an option. `/tmp/x.ps1` is a path
  const isPath = /^\/[^:]*[/.]/.test(arg);
  const [option = "", value] = (isPath ? arg : arg.replace(/^[/\u2013\u2014\u2015]/, "-")).split(/:(.*)/s);
  const flag = option.toLowerCase();
  if (!flag.startsWith("-")) return { meaning: /\.ps1$/i.test(arg) ? "file" : "script" };
  const [, , meaning] =
    POWERSHELL_OPTIONS.find(([name, shortest]) => flag.length >= shortest && name.startsWith(flag)) ?? [];
  return { meaning: meaning ?? (POWERSHELL_VALUE_OPTION.test(flag) ? "takes a value" : "other"), value };
}

/** `/c`, `/k`, `//c` (Git Bash), after grouped switches such as `/d/s/c`. The command may be attached. */
const CMD_RUN = /^(?:\/{1,2}[a-bd-jl-qs-z](?::\w+)?)*\/{1,2}([ckr])([\s\S]*)$/i;

function readCmdScript(args: string[]): ShellScript {
  for (const [at, arg] of args.entries()) {
    const [, letter, attached] = CMD_RUN.exec(arg) ?? [];
    if (letter !== undefined) {
      // For cmd a parenthesis ends a command, but PowerShell fills in `$($env:X)` before cmd starts
      const words = [attached, ...args.slice(at + 1)].filter(Boolean);
      const text = words.join(" ").replace(/\$\((\$[\w:]+)\)/g, "$1");
      return { ...NO_SCRIPT, text, staysOpen: letter.toLowerCase() === "k" };
    }
    if (!arg.startsWith("/")) break;
  }
  return NO_SCRIPT;
}
