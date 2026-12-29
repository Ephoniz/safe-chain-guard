/** What is protected, as messages call it. */
export type ProtectedKind = "safe-chain" | "hook-config" | "project-config" | "guard" | "node";

/**
 * What agents may not change. This is the only list: paths, wildcards, inline code and unpacking all
 * use it, so one line here protects a file against each of them.
 */
interface ProtectedName {
  /** Path below the home folder, or below any folder. */
  name: string;
  /** Set when it is protected in the home folder. */
  home?: ProtectedKind;
  /** Set when it is protected wherever it is. */
  anywhere?: ProtectedKind;
  /** Protected with everything in it. */
  isFolder?: boolean;
  /** The part that is enough to recognize it in a text that we cannot read as a path. */
  hint?: string;
}

export const PROTECTED_NAMES: ProtectedName[] = [
  // Safe Chain
  { name: ".safe-chain", home: "safe-chain", isFolder: true, hint: ".safe-ch" },
  { name: ".aikido", home: "safe-chain", anywhere: "project-config", isFolder: true },
  // Hooks of the agents
  { name: ".gemini/config/hooks.json", home: "hook-config", hint: ".gemini/config" },
  {
    name: ".claude/settings.json",
    home: "hook-config",
    anywhere: "project-config",
    hint: ".claude/settings",
  },
  { name: ".claude/settings.local.json", home: "hook-config", anywhere: "project-config" },
  { name: ".codex/hooks.json", home: "hook-config", anywhere: "project-config" },
  { name: ".codex/config.toml", home: "hook-config", anywhere: "project-config" },
  { name: ".agent/hooks.json", anywhere: "project-config" },
  { name: ".agents/hooks.json", anywhere: "project-config" },
  { name: "_agent/hooks.json", anywhere: "project-config" },
  { name: "_agents/hooks.json", anywhere: "project-config" },
  // Package registries
  { name: ".npmrc", anywhere: "project-config" },
  { name: ".yarnrc", anywhere: "project-config" },
  { name: ".yarnrc.yml", anywhere: "project-config" },
  { name: "bunfig.toml", anywhere: "project-config" },
  { name: "pip.conf", anywhere: "project-config" },
  { name: "pip.ini", anywhere: "project-config" },
  { name: ".pypirc", anywhere: "project-config" },
  { name: "uv.toml", anywhere: "project-config" },
  { name: "poetry.toml", anywhere: "project-config" },
  { name: "pdm.toml", anywhere: "project-config" },
  { name: ".pdm.toml", anywhere: "project-config" },
];

/** A regular expression for any of these names, with `/` or `\` between the parts. */
function anyOf(names: string[]): string {
  return `(?:${names.join("|").replaceAll(".", "\\.").replaceAll("/", "[\\\\/]+")})`;
}

const START = "(?:^|[\\\\/])";
/** Names that are protected in every folder. */
export const PROJECT_FILES = PROTECTED_NAMES.filter((entry) => entry.anywhere).map((entry) => entry.name);

/** The end of a path that is protected in every folder. */
export const PROJECT_FILE = new RegExp(`${START}${anyOf(PROJECT_FILES)}$`, "i");

/**
 * What a text names that is no path: inline code, or a path with a variable that cannot be resolved. A
 * full name counts only as a whole: not in `my-uv.toml` or `.npmrc.example`.
 */
export function findProtectedName(text: string): ProtectedKind | null {
  return NAMES_IN_TEXT.find(({ pattern }) => pattern.test(text))?.kind ?? null;
}

const NAMES_IN_TEXT = PROTECTED_NAMES.map(({ name, home, anywhere, hint }) => ({
  kind: home ?? anywhere ?? null,
  pattern: new RegExp(`${hint ? `${anyOf([hint])}|` : ""}(?<![\\w-])${anyOf([name])}(?![\\w-]|\\.\\w)`, "i"),
}));

/** What the hook files are called inside the folder of their agent: `hooks.json`, `settings.json`. */
export const HOOK_FILES = PROTECTED_NAMES.filter((entry) => entry.home === "hook-config").map(({ name }) =>
  name.slice(name.indexOf("/") + 1),
);
