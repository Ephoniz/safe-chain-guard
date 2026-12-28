/** Checks the words of a command as paths, from the folder that the command is in at that point. */
import type { Word } from "../lexer.ts";
import { classifyPath, type PathContext, type PathHit, PROTECTED_FRAGMENT } from "../protected.ts";

export class ProtectedPaths {
  private readonly context: PathContext;
  /** Looking up a path touches the disk, and commands repeat their words. */
  private readonly known = new Map<string, PathHit | null>();

  constructor(context: PathContext) {
    this.context = context;
  }

  /** Follows a `cd`, so that later relative paths are read from the new folder. */
  enterFolder(folder: string): void {
    const { homeDir, cwd } = this.context;
    const next = folder.replace(/^~(?=[\\/]|$)/, () => homeDir);
    const isAbsolute = /^(?:[\\/]|[A-Za-z]:)/.test(next);
    this.context.cwd = isAbsolute ? next : `${cwd ?? process.cwd()}/${next}`;
  }

  /** What the word reaches: something protected, a folder above it, or nothing (null). */
  classify(word: Word): PathHit | null {
    const flags = `${word.dynamic ? "d" : ""}${word.glob ? "g" : ""}`;
    const key = `${flags}|${this.context.cwd ?? ""}|${word.text}`;
    let hit = this.known.get(key);
    if (hit === undefined) {
      hit = this.classifyParts(word);
      this.known.set(key, hit);
    }
    return hit;
  }

  private classifyParts(word: Word): PathHit | null {
    let first: PathHit | null = null;
    for (const text of possiblePaths(word.text)) {
      const hit = this.classifyText(text, word);
      if (hit?.relation === "inside") return hit;
      first ??= hit;
    }
    return first;
  }

  private classifyText(text: string, { dynamic, glob }: Word): PathHit | null {
    const isUrl = /^[a-z][a-z0-9+.-]+:\/\//i.test(text) && !/^file:/i.test(text);
    if (isUrl) return null;
    const afterHome = text.replace(/^(?:~|\$\{?HOME\}?|\$\{?env:\w+\}?|%USERPROFILE%)/i, "");
    const isUnresolved = dynamic || /[$%`]/.test(afterHome);
    if (isUnresolved && PROTECTED_FRAGMENT.test(text)) return { kind: "hook-config", relation: "inside" };
    const asGlob = glob ? classifyPath(text, this.context, { glob: true }) : null;
    return asGlob ?? classifyPath(text, this.context);
  }
}

/** The word itself, and the path inside `--out=x`, `-ox`, `-Path:x`, `of=x` or `@x`. */
function possiblePaths(text: string): string[] {
  const [, attached] =
    /^(?:--?[\w-]+[=:]|-[a-zA-Z](?=[~./\\$]|[A-Za-z]:[\\/]))([\s\S]+)$/.exec(text) ??
    /^\w+=([\s\S]+)$/.exec(text) ??
    [];
  const paths = [text];
  if (attached !== undefined) paths.push(attached);
  if (text.startsWith("@")) paths.push(text.slice(1));
  return paths;
}
