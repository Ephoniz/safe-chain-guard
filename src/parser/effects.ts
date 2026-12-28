/** What a program does to the files in its arguments. */
import type { Dialect, Word } from "../lexer.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
import { normalizeExecutableName } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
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

export interface Effect {
  /** The words that name files or folders. */
  targets: Word[];
  /** The arguments that are not options. */
  operands: Word[];
  /** Deletes, moves or takes over whole folders. */
  destroys: boolean;
  /** Changes the files it names. If not, it may still do so: the program is not known. */
  changes: boolean;
  /** Moves the files it names into the last one. */
  moves: boolean;
  /** Reads the first operand and writes the second one, and nothing else. */
  copiesOneFile: boolean;
  /** Puts the files it names in the folder it names. */
  placesFiles: boolean;
  /** Fills a folder with files that the command does not name. */
  fillsFolders: boolean;
}

/** Null for a program that only reads. */
export function findEffect(call: StartedCall): Effect | null {
  const written = MAY_NAME_PROTECTED.has(call.name) ? findWritten(call) : "all";
  if (written === "all") return describeChanger(call);
  return written.length > 0 ? writesInto(written, call.args) : null;
}

/** Writes these files, or fills these folders, and nothing else. */
export function writesInto(targets: Word[], operands: Word[]): Effect {
  const no = { destroys: false, moves: false, copiesOneFile: false };
  return { ...no, targets, operands, changes: true, placesFiles: true, fillsFolders: true };
}

/** Names that are also common arguments or options of other programs: `timeout 5 make install`. */
const AMBIGUOUS_NAMES = set("install patch link sc si ac ni sed");

function describeChanger(call: StartedCall): Effect {
  const { name, args, segment, dialect } = call;
  // `timeout 5 bash -c 'cat x'`: the script is read on its own
  const scripts = findWrappedScripts(call).map((script) => script.text);
  const targets = args.filter((arg) => !scripts.includes(arg.text) && !isSwitch(arg.text, dialect));
  const operands = targets.filter((arg) => !arg.text.startsWith("-"));
  // Any word can be the program that does the work: `timeout 5 rm x`, `xargs rm`
  const names = segment.words.map((word) => normalizeExecutableName(word.text));
  const isManager = ALL_PACKAGE_MANAGERS.has(name); // `npm rm x` removes a package, not a file
  const destroys = name === "find" || (!isManager && names.some((word) => CHANGE_FOLDERS.has(word)));
  const startsMutator = names.some((word) => CHANGE_FILES.has(word) && !AMBIGUOUS_NAMES.has(word));
  const moves = names.some((word) => MOVERS.has(word));
  return {
    targets,
    operands,
    destroys,
    changes: destroys || CHANGE_FILES.has(name) || (!isManager && startsMutator),
    moves,
    copiesOneFile: PLAIN_COPIERS.has(name) && operands.length === 2 && args.every(isPlainCopyArgument),
    placesFiles: moves || FILE_PLACERS.has(name),
    fillsFolders: EXTRACTORS.has(name),
  };
}

/** `del /?` and `robocopy a b /Z /R:5` on Windows. A path with one letter would be a drive in Git Bash. */
function isSwitch(text: string, dialect: Dialect): boolean {
  return dialect !== "bash" && /^\/(?:\?|[a-z])(?::.*)?$/i.test(text);
}

/** `cp -l` and others do more than copying. */
function isPlainCopyArgument({ text }: Word): boolean {
  return !text.startsWith("-") || /^-[afprRv]+$/.test(text) || /^-(?:recurse|force)$/i.test(text);
}
