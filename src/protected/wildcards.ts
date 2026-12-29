import { type PathHit, protectedLocations } from "./locations.ts";
import { PROJECT_FILES } from "./names.ts";
import { expandHome, type PathContext, pathRules } from "./paths.ts";

/** Paths with `*`, `?`, `[...]` or `{a,b}`: could the shell expand them to something protected? */

/** One name of a path, such as `.safe*`. */
interface NamePattern {
  text: string;
  matches: RegExp;
}

const WILDCARD = /\*+|\?|\[[^\]]+\]|\{[^{}]*\}/g;

/** Longer patterns cannot be read, and with more `*` and `{a,b}` in one name, matching takes too long. */
const MAX_PATTERN_LENGTH = 1000;
const MAX_OPEN_WILDCARDS = 8;

function readName(text: string): NamePattern {
  const open = text.match(/\*+|\{/g) ?? [];
  const source = open.length > MAX_OPEN_WILDCARDS ? ".*" : toSource(text);
  // Some file systems see no difference between upper and lower case
  return { text, matches: new RegExp(`^${source}$`, "i") };
}

function toSource(pattern: string): string {
  let source = "";
  let end = 0;
  for (const { 0: wildcard, index } of pattern.matchAll(WILDCARD)) {
    source += escapeText(pattern.slice(end, index)) + wildcardSource(wildcard);
    end = index + wildcard.length;
  }
  return source + escapeText(pattern.slice(end));
}

const escapeText = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

function wildcardSource(wildcard: string): string {
  if (wildcard === "?" || wildcard.startsWith("[")) return ".";
  // `{1..9}` has no commas
  if (wildcard.startsWith("*") || !wildcard.includes(",")) return ".*";
  const choices = wildcard.slice(1, -1).split(",");
  return `(?:${choices.map(toSource).join("|")})`;
}

/** Whether a pattern such as `*.json` can stand for this name. */
export const matchesName = (pattern: string, name: string): boolean => readName(pattern).matches.test(name);

export function matchWildcardPath(raw: string, ctx: PathContext): PathHit | null {
  if (raw.length > MAX_PATTERN_LENGTH) return { kind: "hook-config", relation: "inside" };
  const rules = pathRules(ctx.platform);
  const namesOf = (p: string): string[] => p.split(rules.sep).filter(Boolean);

  let p = expandHome(raw, ctx.homeDir);
  if (ctx.platform === "win32") p = p.replace(/^\/([A-Za-z])(?=\/)/, "$1:").replace(/\//g, "\\");
  const absolute = rules.isAbsolute(p) ? p : rules.join(ctx.cwd ?? process.cwd(), p);
  const pattern = namesOf(rules.normalize(absolute)).map(readName);

  const { roots, files } = protectedLocations(ctx);
  const hits = [...roots, ...files].flatMap((location, i): PathHit[] => {
    const relation = comparePaths(pattern, namesOf(location.path), i < roots.length);
    return relation ? [{ kind: location.kind, relation }] : [];
  });
  if (PROJECT_FILES.some((file) => reachesProjectFile(pattern, file, ctx.platform)))
    hits.push({ kind: "project-config", relation: "inside" });
  return hits.find((hit) => hit.relation === "inside") ?? hits[0] ?? null;
}

/** When all names agree, the longer path is inside the shorter one. */
function comparePaths(pattern: NamePattern[], path: string[], isFolder: boolean): PathHit["relation"] | null {
  const shared = pattern.slice(0, path.length);
  if (!shared.every(({ matches }, i) => matches.test(path[i] ?? ""))) return null;
  if (pattern.length < path.length) return "ancestor";
  return pattern.length === path.length || isFolder ? "inside" : null;
}

/** Stands for any other file. No real name has these characters. */
const ANOTHER_NAME = "\0".repeat(30);

/** Does the end of a wildcard mean this file, and not simply all files, or all `.toml` files? */
function reachesProjectFile(pattern: NamePattern[], file: string, platform: NodeJS.Platform): boolean {
  const names = file.split("/");
  const wildcards = pattern.slice(-names.length);
  const matches = names.every((name, i) => {
    const wildcard = wildcards[i];
    // Outside Windows a wildcard does not stand for the dot at the start of a name
    const missesDot = platform !== "win32" && name.startsWith(".") && /^[*?[]/.test(wildcard?.text ?? "");
    return !missesDot && wildcard?.matches.test(name);
  });
  if (!matches || wildcards.at(-1)?.matches.test(ANOTHER_NAME)) return false;
  return names.some((name, i) => !wildcards[i]?.matches.test(name.replace(/[^.]+/, ANOTHER_NAME)));
}
