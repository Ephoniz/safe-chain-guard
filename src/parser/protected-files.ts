/** Whether a program would change a protected file that its arguments name. */
import type { Word } from "../lexer.ts";
import { type PathHit, PROTECTED_FRAGMENT, PROTECTED_LABEL } from "../protected.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
import { quote } from "./findings.ts";
import { isPythonBinary, normalizeExecutableName, withoutTrailingSlashes } from "./names.ts";
import { type ProgramCall, type StartedCall, startsProgram } from "./program-call.ts";
import {
  DESTROYERS,
  EXTRACTORS,
  FILE_PLACERS,
  INTERPRETERS,
  MOVERS,
  MUTATORS,
  PLAIN_COPIERS,
  READERS,
  set,
} from "./programs.ts";
import type { ProtectedPaths } from "./protected-paths.ts";

const HOOK_CONFIG: PathHit = { kind: "hook-config", relation: "inside" };

export function changesProtectedFile(call: ProgramCall, paths: ProtectedPaths): string | null {
  if (!startsProgram(call) || onlyReads(call)) return null;
  const runsCode = INTERPRETERS.has(call.name) || isPythonBinary(call.name);
  const effect = describeEffect(call);
  for (const word of call.args) {
    const hit =
      runsCode && looksLikeCode(word.text)
        ? findChangeInCode(word.text)
        : findChange(word, call.name, effect, paths);
    if (hit) {
      const command = quote(call.segment.raw);
      return `Attempted to modify a ${PROTECTED_LABEL[hit.kind]} via ${command}. Only reading it is allowed.`;
    }
  }
  return null;
}

function onlyReads({ name, argTexts }: StartedCall): boolean {
  if (name === "find") return !argTexts.some((arg) => /^-(?:delete|exec|execdir|ok|fprint)/.test(arg));
  if (name === "sed" || name === "awk" || name === "gawk") {
    return !argTexts.some((arg) => /^-[a-zA-Z]*i|^--in-place/.test(arg));
  }
  return READERS.has(name) || name === "safe-chain";
}

/** What a program does to the files in its arguments. */
interface Effect {
  /** Deletes, moves or takes over whole folders. */
  destroys: boolean;
  /** Changes the files it names. */
  changes: boolean;
  /** Moves the files it names into the last one. */
  moves: boolean;
  /** Reads the first operand and writes the second one, and nothing else. */
  copiesOneFile: boolean;
  /** The arguments that are not options. */
  operands: Word[];
}

/** Names that are also common arguments or options of other programs: `timeout 5 make install`. */
const AMBIGUOUS_NAMES = set("install patch link sc si ac ni sed");

function describeEffect({ name, args, segment }: StartedCall): Effect {
  const operands = args.filter((arg) => !arg.text.startsWith("-"));
  // Any word can be the program that does the work: `timeout 5 rm x`, `xargs rm`
  const names = segment.words.map((word) => normalizeExecutableName(word.text));
  const isManager = ALL_PACKAGE_MANAGERS.has(name); // `npm rm x` removes a package, not a file
  const destroys = name === "find" || (!isManager && names.some((word) => DESTROYERS.has(word)));
  const startsMutator = names.some((word) => MUTATORS.has(word) && !AMBIGUOUS_NAMES.has(word));
  return {
    destroys,
    changes: destroys || MUTATORS.has(name) || (!isManager && startsMutator),
    moves: names.some((word) => MOVERS.has(word)),
    copiesOneFile: PLAIN_COPIERS.has(name) && operands.length === 2 && args.every(isPlainCopyArgument),
    operands,
  };
}

/** `cp -l` and others do more than copying. */
function isPlainCopyArgument({ text }: Word): boolean {
  return !text.startsWith("-") || /^-[afprRv]+$/.test(text) || /^-(?:recurse|force)$/i.test(text);
}

function looksLikeCode(text: string): boolean {
  return text.length > 20 && /[\s(]/.test(text);
}

function findChangeInCode(code: string): PathHit | null {
  const writes = /write|unlink|rename|remove|rm|open\s*\([^)]*["'][wax]|copy|append|truncate/i;
  return PROTECTED_FRAGMENT.test(code) && writes.test(code) ? HOOK_CONFIG : null;
}

/** Files that programs may name, as long as they do not change them: `node <guard>/dist/cli.js doctor`. */
const USED_BY_NAME = set("guard node remote");

function findChange(word: Word, program: string, effect: Effect, paths: ProtectedPaths): PathHit | null {
  const { operands } = effect;
  const hit = paths.classify(word);
  if (!hit || (effect.copiesOneFile && word === operands[0])) return null;
  if (hit.relation === "inside") return USED_BY_NAME.has(hit.kind) && !effect.changes ? null : hit;
  const isDestination = effect.moves && operands.length > 1 && word === operands.at(-1);
  if (effect.destroys && !isDestination) return hit;
  return findPlacedFile(word, program, effect, paths);
}

/** `cp hooks.json ~/.codex/` and `tar -C ~/.codex`: the folder is named, the file is not. */
function findPlacedFile(
  folder: Word,
  program: string,
  effect: Effect,
  paths: ProtectedPaths,
): PathHit | null {
  const target = withoutTrailingSlashes(folder.text.replace(/^(?:--?[\w-]+[=:])/, ""));
  if (EXTRACTORS.has(program) && /(?:^|[\\/])\.(?:codex|claude|gemini)$/i.test(target)) return HOOK_CONFIG;
  if (!effect.moves && !FILE_PLACERS.has(program)) return null;
  for (const source of effect.operands) {
    if (source === folder) continue;
    const name = withoutTrailingSlashes(source.text).split(/[\\/]/).at(-1) ?? "";
    const isWholeFolder = name === "." || name === "*";
    const text = `${target}/${isWholeFolder ? "" : name}`;
    const hit = paths.classify({ ...folder, text, glob: folder.glob || (source.glob && name !== "*") });
    if (hit) return hit;
  }
  return null;
}
