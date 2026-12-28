import { type PathHit, protectedLocations } from "./locations.ts";
import { expandHome, type PathContext, pathRules } from "./paths.ts";

/** Paths with `*`, `?`, `[...]` or `{...}`: could the shell expand them to something protected? */

/** Longer patterns take too long to match, and no real file needs one. */
const MAX_PATTERN_LENGTH = 1000;

const WILDCARDS = /(\*+|\?|\[[^\]]{0,200}\]|\{[^{}]{0,200}\})/;
const ANY_CHARACTER = "[^\\\\/]";

/** One name of a path as a regular expression. `[...]` and `{...}` match more than they do in a shell. */
function nameToRegExp(name: string): RegExp {
  const parts = name.split(WILDCARDS).map((part) => {
    if (part === "?" || /^\[.*\]$/.test(part)) return ANY_CHARACTER;
    if (part.startsWith("*") || /^\{.*\}$/.test(part)) return `${ANY_CHARACTER}*`;
    return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  return new RegExp(`^${parts.join("")}$`, "i");
}

/** Compare name by name. When all names agree, the longer path is inside the shorter one. */
function compareNames(pattern: RegExp[], names: string[], isFolder: boolean): PathHit["relation"] | null {
  const shared = pattern.slice(0, names.length);
  if (!shared.every((name, i) => name.test(names[i] ?? ""))) return null;
  if (pattern.length < names.length) return "ancestor";
  return pattern.length === names.length || isFolder ? "inside" : null;
}

export function matchWildcardPath(raw: string, ctx: PathContext): PathHit | null {
  if (raw.length > MAX_PATTERN_LENGTH) return { kind: "hook-config", relation: "inside" };
  const rules = pathRules(ctx.platform);
  const namesOf = (p: string): string[] => p.split(rules.sep).filter(Boolean);

  let p = expandHome(raw, ctx.homeDir);
  if (ctx.platform === "win32") p = p.replace(/^\/([A-Za-z])(?=\/)/, "$1:").replace(/\//g, "\\");
  const absolute = rules.isAbsolute(p) ? p : rules.join(ctx.cwd ?? process.cwd(), p);
  const pattern = namesOf(rules.normalize(absolute)).map(nameToRegExp);

  const { roots, files } = protectedLocations(ctx);
  const hits = [
    ...roots.map(({ path, kind }) => ({ kind, relation: compareNames(pattern, namesOf(path), true) })),
    ...files.map(({ path, kind }) => ({ kind, relation: compareNames(pattern, namesOf(path), false) })),
  ].filter((hit): hit is PathHit => hit.relation !== null);
  return hits.find((hit) => hit.relation === "inside") ?? hits[0] ?? null;
}
