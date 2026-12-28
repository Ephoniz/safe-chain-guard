import {
  isNative,
  normalizeForComparison,
  type PathContext,
  pathRules,
  resolveRealPathBestEffort,
} from "./paths.ts";

/** The one list of protected files and folders, for edit tools, shell commands and redirections. */

export type ProtectedKind = "safe-chain" | "hook-config" | "project-config" | "guard" | "node" | "remote";

export interface PathHit {
  kind: ProtectedKind;
  /** `inside`: the path is protected. `ancestor`: it is a folder that holds something protected. */
  relation: "inside" | "ancestor";
}

/** Files that configure hooks or package registries. Protected in every folder. */
const PROJECT_FILES = [
  ".agent/hooks.json",
  ".agents/hooks.json",
  "_agent/hooks.json",
  "_agents/hooks.json",
  ".codex/hooks.json",
  ".codex/config.toml",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  "pip.conf",
  "pip.ini",
  ".pypirc",
  "uv.toml",
  "bunfig.toml",
  "poetry.toml",
  "pdm.toml",
  ".pdm.toml",
  ".aikido",
];
const PROJECT_FILE = new RegExp(
  `(?:^|[\\\\/])(?:${PROJECT_FILES.join("|").replaceAll(".", "\\.").replaceAll("/", "[\\\\/]")})$`,
  "i",
);

/** Used when a path holds a variable that cannot be resolved. */
export const PROTECTED_FRAGMENT = new RegExp(
  [
    /\.safe-ch|\.aikido[\\/]/,
    /\.claude[\\/]+settings|\.gemini[\\/]+config/,
    /\.codex[\\/]+(?:hooks\.json|config\.toml)/,
  ]
    .map((part) => part.source)
    .join("|"),
  "i",
);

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

/** Finding the real names opens files, and one command can hold thousands of paths. */
const knownLocations = new Map<string, Locations>();

export function protectedLocations(ctx: PathContext): Locations {
  const { platform, homeDir, safeChainRoot, guardRootDir, nodeExecPath } = ctx;
  const key = JSON.stringify([platform, homeDir, safeChainRoot, guardRootDir, nodeExecPath]);
  const known = knownLocations.get(key);
  if (known) return known;

  const at = (p: string | undefined, kind: ProtectedKind): Location[] => (p ? locate(p, kind, platform) : []);
  const inHome = (...names: string[]): string => pathRules(platform).join(homeDir, ...names);
  const locations: Locations = {
    roots: [
      ...at(inHome(".safe-chain"), "safe-chain"),
      ...at(inHome(".aikido"), "safe-chain"),
      ...at(safeChainRoot, "safe-chain"),
      ...at(guardRootDir, "guard"),
    ],
    files: [
      ...at(inHome(".gemini", "config", "hooks.json"), "hook-config"),
      ...at(inHome(".claude", "settings.json"), "hook-config"),
      ...at(inHome(".claude", "settings.local.json"), "hook-config"),
      ...at(inHome(".codex", "hooks.json"), "hook-config"),
      ...at(inHome(".codex", "config.toml"), "hook-config"),
      ...at(nodeExecPath, "node"),
    ],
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
