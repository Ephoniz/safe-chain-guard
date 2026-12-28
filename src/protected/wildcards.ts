import { type PathHit, protectedLocations } from "./locations.ts";
import { PROJECT_FILES } from "./names.ts";
import { expandHome, type PathContext, pathRules } from "./paths.ts";

/** Paths with `*`, `?`, `[...]` or `{...}`: could the shell expand them to something protected? */

/** Longer patterns take too long to match, and no real file needs one. */
const MAX_PATTERN_LENGTH = 1000;
/** The same for `{a/b,c/d}` groups: each choice is a path of its own. */
const MAX_CHOICES = 64;

export function matchWildcardPath(raw: string, ctx: PathContext): PathHit | null {
  const tooMuch: PathHit = { kind: "hook-config", relation: "inside" };
  if (raw.length > MAX_PATTERN_LENGTH) return tooMuch;
  const paths = expandPathGroups(expandHome(raw, ctx.homeDir));
  if (!paths) return tooMuch;
  const hits = paths.flatMap((path) => matchPattern(path, ctx));
  return hits.find((hit) => hit.relation === "inside") ?? hits[0] ?? null;
}

/**
 * Shells replace `{a,b}` before anything else, so a group can hold whole paths: `{~/.codex,x}/a`.
 * This returns a path for each choice, or null when there are too many. Groups inside one name stay:
 * `matchesName` reads those.
 */
function expandPathGroups(pattern: string): string[] | null {
  const paths: string[] = [];
  const todo = [pattern];
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const group = findGroups(next).find(({ text }) => /[\\/~]|\.\.[,}]/.test(text));
    if (!group) paths.push(next);
    else todo.push(...group.choices.map((choice) => next.replace(group.text, () => choice)));
    if (paths.length + todo.length > MAX_CHOICES) return null;
  }
  return paths;
}

interface Group {
  /** With its braces. */
  text: string;
  /** What stands between the commas. Only one for `{1..9}`, or for a name with braces. */
  choices: string[];
}

/** The group that opens at a position, with the groups inside it. Null when it does not close. */
function readGroup(pattern: string, start: number): Group | null {
  const choices: string[] = [];
  let depth = 0;
  let choiceStart = start + 1;
  for (let i = start; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "{") depth++;
    if (char === "}") depth--;
    if (depth === 0 || (depth === 1 && char === ",")) {
      choices.push(pattern.slice(choiceStart, i));
      choiceStart = i + 1;
    }
    if (depth === 0) return { text: pattern.slice(start, i + 1), choices };
  }
  return null;
}

function findGroups(pattern: string): Group[] {
  const groups: Group[] = [];
  for (let at = pattern.indexOf("{"); at !== -1; at = pattern.indexOf("{", at)) {
    const group = readGroup(pattern, at);
    if (group) groups.push(group);
    at += group?.text.length ?? 1;
  }
  return groups;
}

/** `*`, `?`, `[abc]`, `[!a-z]`, `[]x]`, `[[:alpha:]]`, or any other character. */
const NEXT_PART = /\*|\?|\[[!^]?\]?(?:\[:\w+:\]|[^\]])*\]|[\s\S]/y;

/**
 * Reads a pattern from left to right, and keeps every position in the name where it can be by then.
 * Trying one possibility after the other would take minutes for a pattern like `*{a,b}*{a,b}*...`.
 */
function positionsAfter(pattern: string, name: string, start: number[]): number[] {
  let positions = start;
  for (let at = 0; at < pattern.length && positions.length > 0; ) {
    const group = pattern[at] === "{" ? readGroup(pattern, at) : null;
    if (group && group.choices.length > 1) {
      const reached = group.choices.flatMap((choice) => positionsAfter(choice, name, positions));
      positions = [...new Set(reached)];
      at += group.text.length;
      continue;
    }
    NEXT_PART.lastIndex = at;
    const part = group?.text ?? NEXT_PART.exec(pattern)?.[0] ?? "";
    if (part === "*" || group) {
      const first = Math.min(...positions);
      positions = Array.from({ length: name.length - first + 1 }, (_, i) => first + i);
    } else {
      const isAny = part === "?" || part.length > 1;
      positions = positions.filter((i) => i < name.length && (isAny || name[i] === part)).map((i) => i + 1);
    }
    at += part.length;
  }
  return positions;
}

function matchesName(pattern: string, name: string): boolean {
  if (!/[*?[{]/.test(pattern)) return pattern.toLowerCase() === name.toLowerCase();
  return positionsAfter(pattern.toLowerCase(), name.toLowerCase(), [0]).includes(name.length);
}

/** When all names agree, the longer path is inside the shorter one. */
function comparePaths(pattern: string[], path: string[], isFolder: boolean): PathHit["relation"] | null {
  const shared = pattern.slice(0, path.length);
  if (!shared.every((name, i) => matchesName(name, path[i] ?? ""))) return null;
  if (pattern.length < path.length) return "ancestor";
  return pattern.length === path.length || isFolder ? "inside" : null;
}

/** Does the end of a wildcard mean this file, and not simply all files, or all `.toml` files? */
function reachesProjectFile(pattern: string[], file: string, platform: NodeJS.Platform): boolean {
  const names = file.split("/");
  const wildcards = pattern.slice(-names.length);
  const matches = names.every((name, i) => {
    const wildcard = wildcards[i] ?? "";
    // Outside Windows a wildcard does not stand for the dot at the start of a name
    const missesDot = platform !== "win32" && name.startsWith(".") && /^[*?[]/.test(wildcard);
    return !missesDot && matchesName(wildcard, name);
  });
  if (!matches || matchesName(wildcards.at(-1) ?? "", ANOTHER_NAME)) return false;
  return names.some((name, i) => !matchesName(wildcards[i] ?? "", name.replace(/[^.]+/, ANOTHER_NAME)));
}

/** Stands for any other file. No real name has these characters. */
const ANOTHER_NAME = "\0".repeat(30);

function matchPattern(raw: string, ctx: PathContext): PathHit[] {
  const rules = pathRules(ctx.platform);
  const namesOf = (p: string): string[] => p.split(rules.sep).filter(Boolean);

  let p = expandHome(raw, ctx.homeDir);
  if (ctx.platform === "win32") p = p.replace(/^\/([A-Za-z])(?=\/)/, "$1:").replace(/\//g, "\\");
  const absolute = rules.isAbsolute(p) ? p : rules.join(ctx.cwd ?? process.cwd(), p);
  const pattern = namesOf(rules.normalize(absolute));

  const { roots, files } = protectedLocations(ctx);
  const hits = [...roots, ...files].flatMap((location, i) => {
    const relation = comparePaths(pattern, namesOf(location.path), i < roots.length);
    return relation ? [{ kind: location.kind, relation }] : [];
  });
  if (PROJECT_FILES.some((file) => reachesProjectFile(pattern, file, ctx.platform)))
    hits.push({ kind: "project-config", relation: "inside" });
  return hits;
}
