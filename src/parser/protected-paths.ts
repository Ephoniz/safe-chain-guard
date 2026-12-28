/** Checks the words of a command as paths, from the folders that the command can be in at that point. */
import type { Word } from "../lexer.ts";
import { classifyPath, type PathContext, type PathHit, PROTECTED_FRAGMENT } from "../protected.ts";
import type { Variables } from "./variables.ts";
import type { WorkBudget } from "./work-budget.ts";
import { expandHome, WorkingFolders } from "./working-folders.ts";

/** One path that a word can stand for. */
interface Candidate {
  text: string;
  /** Where it starts, if it is relative. */
  folder: string;
  dynamic: boolean;
  glob: boolean;
}

const isRelative = (text: string): boolean => !/^(?:[\\/~]|[a-z]:|file:)/i.test(expandHome(text, "/"));
const isPattern = (text: string): boolean => /[*?[{]/.test(text);
const hasExpansion = (text: string): boolean => /[$%`]/.test(text);

export class ProtectedPaths {
  readonly folders: WorkingFolders;
  private readonly context: PathContext;
  private readonly variables: Variables;
  private readonly budget: WorkBudget;
  /** Looking up a path touches the disk, and commands repeat their words. */
  private readonly known = new Map<string, PathHit | null>();

  constructor(context: PathContext, variables: Variables, budget: WorkBudget) {
    const { cwd = process.cwd(), homeDir, platform } = context;
    this.context = context;
    this.folders = new WorkingFolders(cwd, homeDir, platform, budget);
    this.variables = variables;
    this.budget = budget;
  }

  /** What the word reaches: something protected, a folder above it, or nothing (null). */
  classify(word: Word): PathHit | null {
    let first: PathHit | null = null;
    for (const candidate of this.candidates(word)) {
      const hit = this.lookUp(candidate);
      if (hit?.relation === "inside") return hit;
      first ??= hit;
    }
    return first;
  }

  private *candidates({ text, dynamic, glob }: Word): Generator<Candidate> {
    for (const path of possiblePaths(text)) yield* this.fromFolders(path, dynamic, glob);
    if (!dynamic) return;
    for (const path of this.variables.expand(text).flatMap(possiblePaths)) {
      yield* this.fromFolders(path, false, glob || isPattern(path));
    }
  }

  private *fromFolders(text: string, dynamic: boolean, glob: boolean): Generator<Candidate> {
    const { current } = this.folders;
    if (!isRelative(text)) {
      yield { text, folder: current[0] ?? ".", dynamic, glob };
      return;
    }
    for (const folder of current) {
      // After `cd $D` or `cd ~/.c*` the folder has to be read together with the path
      const isOpen = hasExpansion(folder) || isPattern(folder);
      yield { text: isOpen ? `${folder}/${text}` : text, folder, dynamic, glob: glob || isPattern(folder) };
      // Nobody knows where `cd $D` goes. The home folder is likely, and what is protected there has a dot
      if (hasExpansion(folder) && /^(?:\.[\\/])*\.[^.\\/]/.test(text)) {
        yield { text, folder: this.context.homeDir, dynamic, glob };
      }
    }
  }

  private lookUp(candidate: Candidate): PathHit | null {
    const { text, folder, dynamic, glob } = candidate;
    const key = `${dynamic ? "d" : ""}${glob ? "g" : ""}|${folder}|${text}`;
    let hit = this.known.get(key);
    if (hit === undefined) {
      // One step for each folder on the way, because each one may be read from disk
      this.budget.spend(folder.split(/[\\/]/).length + text.split(/[\\/]/).length + text.length / 200);
      hit = this.check(candidate);
      this.known.set(key, hit);
    }
    this.budget.spend(0.05);
    return hit;
  }

  private check({ text, folder, dynamic, glob }: Candidate): PathHit | null {
    const isUrl = /^[a-z][a-z0-9+.-]+:\/\//i.test(text) && !/^file:/i.test(text);
    if (isUrl) return null;
    const isUnresolved = dynamic || hasExpansion(expandHome(text, ""));
    if (isUnresolved && PROTECTED_FRAGMENT.test(text)) return { kind: "hook-config", relation: "inside" };
    const path = expandHome(text, this.context.homeDir);
    const context = { ...this.context, cwd: folder };
    return (glob ? classifyPath(path, context, { glob: true }) : null) ?? classifyPath(path, context);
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
