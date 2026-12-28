import { resolveRealPathBestEffort } from "./links.ts";
import { PROJECT_FILE, PROTECTED_NAMES, type ProtectedKind } from "./names.ts";
import { isNative, normalizeForComparison, type PathContext, pathRules } from "./paths.ts";

/** Where the protected files and folders of this user are, and whether a path reaches one of them. */

export interface PathHit {
  kind: ProtectedKind;
  /** `inside`: the path is protected. `ancestor`: it is a folder that holds something protected. */
  relation: "inside" | "ancestor";
}

interface Location {
  /** In comparison form. */
  path: string;
  kind: ProtectedKind;
}

interface Locations {
  /** Folders protected with everything in them. */
  roots: Location[];
  files: Location[];
}

/** A location under its own name and, when it is a link, also under its real one. */
function locate(p: string, kind: ProtectedKind, platform: NodeJS.Platform): Location[] {
  const names = new Set([normalizeForComparison(p, platform)]);
  if (isNative(platform)) names.add(normalizeForComparison(resolveRealPathBestEffort(p), platform));
  return [...names].map((name) => ({ path: name, kind }));
}

/**
 * Kept for as long as the process runs, because one command can hold thousands of paths. The hook is a
 * new process for each tool call, so it always sees links as they are now. A program that uses this
 * package for longer keeps the places that it saw first.
 */
const knownLocations = new Map<string, Locations>();

export function protectedLocations(ctx: PathContext): Locations {
  const { platform, homeDir, safeChainRoot, guardRootDir, nodeExecPath } = ctx;
  const key = JSON.stringify([platform, homeDir, safeChainRoot, guardRootDir, nodeExecPath]);
  const known = knownLocations.get(key);
  if (known) return known;

  const at = (p: string | undefined, kind: ProtectedKind): Location[] => (p ? locate(p, kind, platform) : []);
  const inHome = (isFolder: boolean): Location[] =>
    PROTECTED_NAMES.flatMap((entry) => {
      const place = pathRules(platform).join(homeDir, ...entry.name.split("/"));
      return entry.home && Boolean(entry.isFolder) === isFolder ? at(place, entry.home) : [];
    });
  const locations: Locations = {
    roots: [...inHome(true), ...at(safeChainRoot, "safe-chain"), ...at(guardRootDir, "guard")],
    files: [...inHome(false), ...at(nodeExecPath, "node")],
  };
  knownLocations.set(key, locations);
  return locations;
}

function isInside(child: string, parent: string, platform: NodeJS.Platform): boolean {
  const { sep } = pathRules(platform);
  return child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);
}

/** Compare a path in comparison form with the protected ones. */
export function matchLocation(target: string, ctx: PathContext): PathHit | null {
  const { roots, files } = protectedLocations(ctx);
  const container =
    roots.find((root) => isInside(target, root.path, ctx.platform)) ??
    files.find((file) => target === file.path);
  if (container) return { kind: container.kind, relation: "inside" };
  if (PROJECT_FILE.test(target)) return { kind: "project-config", relation: "inside" };

  const content = [...roots, ...files].find((item) => isInside(item.path, target, ctx.platform));
  return content ? { kind: content.kind, relation: "ancestor" } : null;
}
