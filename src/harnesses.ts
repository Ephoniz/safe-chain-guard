/**
 * Translates between the guard and the hooks of Claude Code, Codex and Antigravity.
 *
 * - `harnesses/input.ts`: what each agent sends, in one form for all of them.
 * - `harnesses/output.ts`: the answer, in the format of each agent.
 */
export { inferShellFlavor, parseHookInput, UnreadableCall } from "./harnesses/input.ts";
export { formatDenyOutput, formatHookOutput } from "./harnesses/output.ts";
