/** Whether a program would change a protected file that its arguments name. */
import type { Word } from "../lexer.ts";
import {
  findProtectedName,
  HOOK_FILES,
  type PathHit,
  PROTECTED_LABEL,
  type ProtectedKind,
} from "../protected.ts";
import { codeChangesFiles, joinPaths } from "./code.ts";
import { type Action, type Effect, findEffect } from "./effects.ts";
import { quote } from "./findings.ts";
import { launcher } from "./launchers.ts";
import { isPythonBinary, withoutTrailingSlashes } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
import { CHANGE_FOLDERS, INTERPRETERS, PLAIN_COPIERS } from "./programs.ts";
import type { ProtectedPaths } from "./protected-paths.ts";

export function changesProtectedFile(call: StartedCall, paths: ProtectedPaths): string | null {
  const runsCode = INTERPRETERS.has(call.name) || isPythonBinary(call.name);
  const effect = findEffect(call);
  const targets = effect?.targets ?? [];
  const isCode = ({ text }: Word): boolean => runsCode && /[\s(]/.test(text) && text.length > 20;
  const code = [...(runsCode ? call.segment.stdin : []), ...targets.filter(isCode).map(({ text }) => text)];
  for (const text of code) {
    const kind = codeChangesFiles(text) ? findProtectedName(joinPaths(text)) : null;
    if (kind) return describe(kind, call);
  }
  for (const word of targets) {
    const hit = effect && !isCode(word) ? findChange(word, effect, call, paths) : null;
    if (hit) return describe(hit.kind, call, effect?.action);
  }
  return null;
}

/** `[System.IO.File]::Delete`, but not `::ReadAllText` */
const FILE_METHOD = /^\[(?:System\.)?IO\.(?:File|Directory)\]::(?!Read|Exists|Get|Enumerate)/i;

/** A change to a protected file that another command names: the one before the `|` or the `(`. */
export function changesFileOfNeighbour(
  previous: StartedCall,
  call: StartedCall,
  paths: ProtectedPaths,
): string | null {
  for (const name of filesFromNeighbour(previous, call)) {
    const word = { ...name, text: name.text.replace(/,$/, "") };
    const hit = findChange(word, { action: "fills", targets: [word], operands: [word] }, call, paths);
    if (hit) return describe(hit.kind, call);
  }
  return null;
}

/** The words that name the files. None when neither command changes what the other one names. */
function filesFromNeighbour(previous: StartedCall, call: StartedCall): Word[] {
  const { segment, dialect, program, args } = call;
  // `ls x | xargs rm`, `Get-Item x | Remove-Item`
  if (segment.precedingOperator === "|")
    return changesPipedFiles(call) ? [previous.program, ...previous.args] : [];
  // `Remove-Item (Get-Item x)`, `[IO.File]::Delete("x")`
  const isArgument = dialect === "powershell" && segment.precedingOperator === "(";
  const changesArgument = CHANGE_FOLDERS.has(previous.name) || FILE_METHOD.test(previous.program.text);
  return isArgument && changesArgument ? [program, ...args] : [];
}

function changesPipedFiles(call: StartedCall): boolean {
  if (call.dialect === "powershell" && CHANGE_FOLDERS.has(call.name)) return true;
  // `ls x | xargs -I{} cp {} backup` only reads them
  const onlyCopies = call.argTexts.some((arg) => PLAIN_COPIERS.has(arg));
  if (!launcher(call.name).readsFileNames || onlyCopies) return false;
  return findEffect(call)?.action !== "unknown";
}

function describe(kind: ProtectedKind, { segment, program }: StartedCall, action?: Action): string {
  const command = quote(segment.raw);
  if (action === "unknown") {
    const hint = "Use a program that only reads, such as cat or Get-Content.";
    return `'${program.text}' may change a ${PROTECTED_LABEL[kind]}: ${command}. ${hint}`;
  }
  return `Attempted to modify a ${PROTECTED_LABEL[kind]} via ${command}. Only reading it is allowed.`;
}

/** Whether the program may do this to that kind of file, although it is protected. */
function isAllowed(kind: ProtectedKind, { action }: Effect, { name, argTexts }: StartedCall): boolean {
  // `node <guard>/dist/cli.js doctor`: an unknown program may name these files
  if (action === "unknown") return kind === "guard" || kind === "node";
  // `git checkout -- .npmrc` brings back the version of the project
  const isVersioned = name === "git" && argTexts.some((arg) => /^(?:checkout|restore|rm|mv)$/.test(arg));
  return kind === "project-config" && isVersioned;
}

function findChange(word: Word, effect: Effect, call: StartedCall, paths: ProtectedPaths): PathHit | null {
  const { action, operands } = effect;
  const hit = paths.classify(word);
  if (!hit) return null;
  if (hit.relation === "inside") return isAllowed(hit.kind, effect, call) ? null : hit;
  // From here on, it is a folder with something protected in it
  const isDestination = operands.length > 1 && word === operands.at(-1);
  if (action === "deletes" || (action === "moves" && !isDestination)) return hit;
  return findPlacedFile(word, effect, paths);
}

/** `cp hooks.json ~/.codex/` and `tar -C ~/.codex`: the folder is named, the file is not. */
function findPlacedFile(folder: Word, { action, operands }: Effect, paths: ProtectedPaths): PathHit | null {
  const target = withoutTrailingSlashes(folder.text.replace(/^(?:--?[\w-]+[=:])/, ""));
  const inFolder = (name: string, glob = false): PathHit | null =>
    paths.classify({ ...folder, text: `${target}/${name}`, glob: folder.glob || glob });
  // An archive or a repository may bring any of them
  if (action === "fills" && HOOK_FILES.some((name) => inFolder(name)?.relation === "inside")) {
    return { kind: "hook-config", relation: "inside" };
  }
  const sources = action === "places" || action === "moves" ? operands : [];
  for (const source of sources) {
    if (source === folder) continue;
    const name = withoutTrailingSlashes(source.text).split(/[\\/]/).at(-1) ?? "";
    const isWholeFolder = name === "." || name === "*";
    const hit = isWholeFolder ? inFolder("") : inFolder(name, source.glob);
    if (hit) return hit;
  }
  return null;
}
