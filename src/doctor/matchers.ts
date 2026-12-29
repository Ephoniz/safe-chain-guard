import type { HarnessKind } from "../types.ts";

/** "unknown": doctor cannot read this matcher, but the agent may be able to. */
export type Coverage = "yes" | "no" | "unknown";

/** A matcher with only these characters is a list of exact names. Any other one is a regular expression. */
const NAME_LISTS: Partial<Record<HarnessKind, { characters: RegExp; separator: RegExp }>> = {
  claude: { characters: /^[\w\s,|-]+$/, separator: /[|,]/ },
  codex: { characters: /^[\w|]+$/, separator: /\|/ },
  // Antigravity does not document it. As a regular expression it covers the most, so there is no false alarm
};

/** Does a hook with this matcher run for this tool? */
export function covers(harness: HarnessKind, matcher: unknown, tool: string): Coverage {
  if (matcher === undefined || matcher === "" || matcher === "*") return "yes";
  if (typeof matcher !== "string") return "no";

  const list = NAME_LISTS[harness];
  if (list?.characters.test(matcher)) {
    const names = matcher.split(list.separator).map((name) => name.trim());
    return names.includes(tool) ? "yes" : "no";
  }
  try {
    return new RegExp(matcher).test(tool) ? "yes" : "no";
  } catch {
    // Only Claude Code uses the regular expressions of JavaScript
    return harness === "claude" ? "no" : "unknown";
  }
}
