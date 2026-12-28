/** Whether a program would change a protected file that its arguments name. */
import type { Word } from "../lexer.ts";
import {
  findProtectedName,
  HOOK_FILES,
  matchesName,
  type PathHit,
  PROTECTED_LABEL,
  type ProtectedKind,
} from "../protected.ts";
import { codeChangesFiles, joinPaths } from "./code.ts";
import { type Action, type Effect, findEffect } from "./effects.ts";
import { quote } from "./findings.ts";
import { runsCode } from "./interpreters.ts";
import { launcher } from "./launchers.ts";
import { withoutTrailingSlashes } from "./names.ts";
import { type StartedCall, startedBy } from "./program-call.ts";
import { CHANGE_FILES, CHANGE_FOLDERS, PLAIN_COPIERS } from "./programs.ts";
import type { ProtectedPaths } from "./protected-paths.ts";

export function changesProtectedFile(call: StartedCall, paths: ProtectedPaths): string | null {
  const mayBeCode = runsCode(call.name);
  const effect = findEffect(call);
  const targets = effect?.targets ?? [];
  const isCode = ({ text }: Word): boolean => mayBeCode && /[\s(]/.test(text) && text.length > 20;
  const code = [...(mayBeCode ? call.segment.stdin : []), ...targets.filter(isCode).map(({ text }) => text)];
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

/** `[System.IO.File]::Delete`, but not `::ReadAllText`; and `$client.DownloadFile` */
const FILE_METHOD =
  /^\[(?:System\.)?IO\.(?:File|Directory)\]::(?!Read|Exists|Get|Enumerate)|\.DownloadFile$/i;

/** A change to a protected file that another command names: the one before the `|` or the `(`. */
export function changesFileOfNeighbour(
  previous: StartedCall,
  call: StartedCall,
  paths: ProtectedPaths,
): string | null {
  const { segment, dialect } = call;
  const effect =
    segment.precedingOperator === "|"
      ? changesPipedFiles(call) && describeNames(previous)
      : dialect === "powershell" && segment.precedingOperator === "(" && changesArgument(previous, call);
  if (!effect) return null;
  for (const word of effect.targets) {
    const hit = findChange(word, effect, call, paths);
    if (hit) return describe(hit.kind, call);
  }
  return null;
}

/** `Remove-Item (Get-Item x)`, `Set-Content (Join-Path $HOME x)`, `[IO.File]::Delete("x")` */
function changesArgument(previous: StartedCall, call: StartedCall): Effect | null {
  if (!expectsFileToChange(previous)) return null;
  const words = [call.program, ...call.args].flatMap((word) =>
    word.text.split(",").map((text) => ({ ...word, text })),
  );
  return { action: "fills", targets: [...words, joinedPath(call)], operands: [] };
}

/** `Join-Path $HOME .npmrc` and `$HOME + '\.npmrc'` as one path. */
function joinedPath({ program, args }: StartedCall): Word {
  const parts = [program, ...args].map(({ text }) => text.replace(/,.*/, ""));
  const text = parts.filter((part) => !/^(?:-\w+|\+|join-path)$/i.test(part)).join("/");
  return { ...program, text, dynamic: true };
}

/** The next argument is a file that the program changes, and not a text or a file that it reads. */
function expectsFileToChange({ name, program, argTexts }: StartedCall): boolean {
  if (CHANGE_FOLDERS.has(name) || FILE_METHOD.test(program.text)) return true;
  if (!CHANGE_FILES.has(name)) return false;
  const isCopier = PLAIN_COPIERS.has(name);
  const last = argTexts.at(-1) ?? "";
  if (last.startsWith("-")) return (isCopier ? /^-dest/i : /^-(?:literal|file)?path$|^-outfile$/i).test(last);
  return argTexts.filter((arg) => !arg.startsWith("-")).length === (isCopier ? 1 : 0);
}

/** What happens to the files that a program prints the names of: `ls x | xargs rm` */
function describeNames({ name, program, args }: StartedCall): Effect {
  const at = args.findIndex((arg) => /^-i?name$/.test(arg.text));
  const pattern = args[at + 1];
  if (name !== "find" || at < 0 || !pattern) {
    return { action: "fills", targets: [program, ...args], operands: [] };
  }
  // `find ~/.claude -name '*.md'` finds no settings, although they are in that folder
  const findsHooks = HOOK_FILES.some((file) => matchesName(pattern.text, file));
  return { action: findsHooks ? "deletes" : "places", targets: args, operands: [] };
}

function changesPipedFiles(call: StartedCall): boolean {
  if (call.dialect === "powershell" && CHANGE_FOLDERS.has(call.name)) return true;
  // `ls x | xargs -I{} cp {} backup` only reads them
  const onlyCopies = call.argTexts.some((arg) => PLAIN_COPIERS.has(arg));
  if (!launcher(call.name).readsFileNames || onlyCopies) return false;
  const effect = findEffect(startedBy(call) ?? call);
  return effect !== null && effect.action !== "unknown";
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
  // `cp ../other/.npmrc .`: nothing in the folder has to be protected yet
  if (!hit) return /(?:^|[\\/])\.{0,2}$/.test(word.text) ? findPlacedFile(word, effect, paths) : null;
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
