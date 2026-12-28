/** What a program does to the files in its arguments. */
import type { Dialect, Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
import { normalizeExecutableName } from "./names.ts";
import { isExpression, type StartedCall } from "./program-call.ts";
import {
  CHANGE_FILES,
  CHANGE_FOLDERS,
  EXTRACTORS,
  FILE_PLACERS,
  MAY_NAME_PROTECTED,
  MOVERS,
  PLAIN_COPIERS,
  set,
} from "./programs.ts";
import { findWrappedScripts } from "./wrapped-scripts.ts";
import { findWritten } from "./writing-forms.ts";

/**
 * - `unknown`: nobody knows what it does to the files it names, so it may change them.
 * - `writes`: changes them.
 * - `places`: also puts them in a folder under their own name: `cp hooks.json ~/.codex`.
 * - `fills`: also brings files that the command does not name: `tar -x`, `git clone`, `| xargs rm`.
 * - `deletes`: deletes or takes over whole folders.
 * - `moves`: takes them away, and puts them in the last one.
 */
export type Action = "unknown" | "writes" | "places" | "fills" | "deletes" | "moves";

export interface Effect {
  action: Action;
  /** The words that name what it changes. */
  targets: Word[];
  /** All arguments that are not options. */
  operands: Word[];
}

/** Null for a program that only reads. */
export function findEffect(call: StartedCall): Effect | null {
  if (isExpression(call)) return null;
  const written = MAY_NAME_PROTECTED.has(call.name) ? findWritten(call) : "all";
  if (written === "all") return describeChanger(call);
  return written.length > 0 ? { action: "fills", targets: written, operands: call.args } : null;
}

function describeChanger(call: StartedCall): Effect {
  const { name, args, dialect } = call;
  // `bash -c 'cat x'`: the script is read on its own
  const inScripts = findWrappedScripts(call).flatMap((script) => script.words);
  const named = args.filter((arg) => !inScripts.includes(arg) && !isSwitch(arg.text, dialect));
  const operands = named.filter((arg) => !arg.text.startsWith("-"));
  const copiesOneFile = PLAIN_COPIERS.has(name) && operands.length === 2 && args.every(isPlainCopyArgument);
  const targets = copiesOneFile ? named.filter((arg) => arg !== operands[0]) : named;
  return { action: findAction(call), targets: [...targets, ...savedUnderOwnName(call)], operands };
}

/** `curl -O https://x/.npmrc` and `wget https://x/.npmrc` write `.npmrc`. */
function savedUnderOwnName({ name, args, argTexts }: StartedCall): Word[] {
  const namesOutput = argTexts.some((arg) => /^(?:-[a-zA-Z]*O|--remote-name)/.test(arg));
  // The same letter means the opposite: `wget -O file`
  if (name === "curl" ? !namesOutput : name !== "wget" || namesOutput) return [];
  const addresses = args.filter(({ text }) => /^https?:/i.test(text));
  return addresses.map((word) => ({ ...word, text: word.text.replace(/[?#].*$/, "").replace(/^.*\//, "") }));
}

/** Names that are also common arguments or options of other programs: `timeout 5 make install`. */
const AMBIGUOUS_NAMES = set("install patch link sc si ac ni sed");

function findAction({ name, segment }: StartedCall): Action {
  if (name === "find") return "deletes";
  if (ALL_PACKAGE_MANAGERS.has(name)) return "unknown"; // `npm rm x` removes a package, not a file
  // Any word can be the program that does the work: `timeout 5 rm x`, `xargs rm`
  const names = segment.words.map((word) => normalizeExecutableName(word.text));
  if (names.some((word) => MOVERS.has(word))) return "moves";
  if (names.some((word) => CHANGE_FOLDERS.has(word))) return "deletes";
  if (EXTRACTORS.has(name)) return "fills";
  if (FILE_PLACERS.has(name)) return "places";
  const startsWriter = names.some((word) => CHANGE_FILES.has(word) && !AMBIGUOUS_NAMES.has(word));
  return CHANGE_FILES.has(name) || startsWriter ? "writes" : "unknown";
}

/** `del /?` and `robocopy a b /Z /R:5` on Windows. A path with one letter would be a drive in Git Bash. */
function isSwitch(text: string, dialect: Dialect): boolean {
  return dialect !== "bash" && /^\/(?:\?|[a-z])(?::.*)?$/i.test(text);
}

/** `cp -l` and others do more than copying. */
function isPlainCopyArgument({ text }: Word): boolean {
  return !text.startsWith("-") || /^-[afprRv]+$/.test(text) || /^-(?:recurse|force)$/i.test(text);
}
