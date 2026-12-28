/** Whether a program would change a protected file that its arguments name. */
import type { Word } from "../lexer.ts";
import {
  HOOK_FILES,
  type PathHit,
  PROTECTED_FRAGMENT,
  PROTECTED_LABEL,
  type ProtectedKind,
} from "../protected.ts";
import { codeChangesFiles, joinPaths } from "./code.ts";
import { type Effect, findEffect, writesInto } from "./effects.ts";
import { quote } from "./findings.ts";
import { isPythonBinary, withoutTrailingSlashes } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
import { CHANGE_FOLDERS, INTERPRETERS, PLAIN_COPIERS, set } from "./programs.ts";
import type { ProtectedPaths } from "./protected-paths.ts";

const HOOK_CONFIG: PathHit = { kind: "hook-config", relation: "inside" };

export function changesProtectedFile(call: StartedCall, paths: ProtectedPaths): string | null {
  const runsCode = INTERPRETERS.has(call.name) || isPythonBinary(call.name);
  if (runsCode && call.segment.stdin.some(changesProtectedFileInCode)) return describe(HOOK_CONFIG, call);
  const effect = findEffect(call);
  for (const word of effect?.targets ?? []) {
    const isCode = runsCode && /[\s(]/.test(word.text) && word.text.length > 20;
    if (isCode && changesProtectedFileInCode(word.text)) return describe(HOOK_CONFIG, call);
    const hit = effect && !isCode ? findChange(word, effect, call, paths) : null;
    if (hit) return describe(hit, call);
  }
  return null;
}

/** They take the names of files from the pipe. */
const NAME_READERS = set("xargs parallel");
/** `[System.IO.File]::Delete`, but not `::ReadAllText` */
const FILE_METHOD = /^\[(?:System\.)?IO\.(?:File|Directory)\]::(?!Read|Exists|Get|Enumerate)/i;

/** `ls x | xargs rm`, `Get-Item x | Remove-Item`, `Remove-Item (Get-Item x)`, `[IO.File]::Delete("x")` */
export function changesFileOfNeighbour(
  previous: StartedCall,
  call: StartedCall,
  paths: ProtectedPaths,
): string | null {
  const { segment, dialect } = call;
  const isPowershell = dialect === "powershell";
  // `ls x | xargs -I{} cp {} backup` only reads them
  const takesNames = NAME_READERS.has(call.name) && !call.argTexts.some((arg) => PLAIN_COPIERS.has(arg));
  const isChanger =
    (takesNames && findEffect(call)?.changes) || (isPowershell && CHANGE_FOLDERS.has(call.name));
  const isPiped = segment.precedingOperator === "|" && isChanger;
  const changesResult = CHANGE_FOLDERS.has(previous.name) || FILE_METHOD.test(previous.program.text);
  const isInParentheses = isPowershell && segment.precedingOperator === "(" && changesResult;
  const names = isPiped ? previous.args : isInParentheses ? [call.program, ...call.args] : [];
  for (const name of names) {
    const word = { ...name, text: name.text.replace(/,$/, "") };
    const hit = findChange(word, writesInto([word], [word]), call, paths);
    if (hit) return describe(hit, call);
  }
  return null;
}

function describe({ kind }: PathHit, { segment }: StartedCall): string {
  const command = quote(segment.raw);
  return `Attempted to modify a ${PROTECTED_LABEL[kind]} via ${command}. Only reading it is allowed.`;
}

function changesProtectedFileInCode(code: string): boolean {
  return PROTECTED_FRAGMENT.test(joinPaths(code)) && codeChangesFiles(code);
}

/** Whether the program may do this to that kind of file, although it is protected. */
function isAllowed(kind: ProtectedKind, { changes }: Effect, { name, argTexts }: StartedCall): boolean {
  // `node <guard>/dist/cli.js doctor`: an unknown program may name these files
  if (!changes) return kind === "guard" || kind === "node" || kind === "remote";
  // `git checkout -- .npmrc` brings back the version of the project
  const isVersioned = name === "git" && argTexts.some((arg) => /^(?:checkout|restore|rm|mv)$/.test(arg));
  return kind === "project-config" && isVersioned;
}

function findChange(word: Word, effect: Effect, call: StartedCall, paths: ProtectedPaths): PathHit | null {
  const { operands } = effect;
  const hit = paths.classify(word);
  if (!hit || (effect.copiesOneFile && word === operands[0])) return null;
  if (hit.relation === "inside") return isAllowed(hit.kind, effect, call) ? null : hit;
  const isDestination = effect.moves && operands.length > 1 && word === operands.at(-1);
  if (effect.destroys && !isDestination) return hit;
  return findPlacedFile(word, effect, paths);
}

/** `cp hooks.json ~/.codex/` and `tar -C ~/.codex`: the folder is named, the file is not. */
function findPlacedFile(folder: Word, effect: Effect, paths: ProtectedPaths): PathHit | null {
  const target = withoutTrailingSlashes(folder.text.replace(/^(?:--?[\w-]+[=:])/, ""));
  const inFolder = (name: string, glob = false): PathHit | null =>
    paths.classify({ ...folder, text: `${target}/${name}`, glob: folder.glob || glob });
  // An archive or a repository may bring any of them
  if (effect.fillsFolders && HOOK_FILES.some((name) => inFolder(name)?.relation === "inside")) {
    return HOOK_CONFIG;
  }
  if (!effect.placesFiles) return null;
  for (const source of effect.operands) {
    if (source === folder) continue;
    const name = withoutTrailingSlashes(source.text).split(/[\\/]/).at(-1) ?? "";
    const isWholeFolder = name === "." || name === "*";
    const hit = isWholeFolder ? inFolder("") : inFolder(name, source.glob);
    if (hit) return hit;
  }
  return null;
}
