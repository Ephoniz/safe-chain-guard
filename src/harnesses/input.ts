import type { HarnessKind, ParsedHookInput, ShellFlavor } from "../types.ts";

/** Reads what each agent sends to its hooks before it uses a tool. */

type Fields = Record<string, unknown>;

function isRecord(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFilledText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** The fields that hold text, in the order of the names. */
function textsIn(fields: Fields, names: string[]): string[] {
  return names.map((name) => fields[name]).filter((value) => typeof value === "string");
}

function pathsIn(fields: Fields, names: string[]): string[] {
  return textsIn(fields, names)
    .map((text) => text.trim())
    .filter(Boolean);
}

function isPatch(text: string): boolean {
  return (
    /^\s*(?:\S+\s*)?\*\*\* Begin Patch/.test(text) || /^\*\*\*\s+(?:Update|Add|Delete)\s+File:/m.test(text)
  );
}

/** The files that a patch in Codex's own format changes, moves or deletes. */
function pathsInPatch(patch: string): string[] {
  // Spaces only: `\s` would run into the next line and hide the file named there
  const lines = patch.matchAll(/^\*\*\*[ \t]+(?:(?:Update|Add|Delete)[ \t]+File|Move[ \t]+to):[ \t]+(.+)$/gm);
  return [...lines].map(([, name = ""]) => name.trim()).filter(Boolean);
}

/** Every tool has its own name for the field that holds the file. */
const PATH_FIELDS = [
  "Path",
  "path",
  "file_path",
  "filePath",
  "notebook_path",
  "notebookPath",
  "target_file",
  "TargetFile",
  "AbsolutePath",
  "destination",
];
const PATH_FIELDS_OF_AN_EDIT = ["path", "file_path", "filePath", "TargetFile"];
const PATCH_FIELDS = ["patch", "input", "diff", "command"];

function readFilePaths(args: Fields): string[] {
  const edits = Array.isArray(args.edits) ? args.edits.filter(isRecord) : [];
  const patches = textsIn(args, PATCH_FIELDS).filter(isPatch);
  return [
    ...new Set([
      ...pathsIn(args, PATH_FIELDS),
      ...edits.flatMap((edit) => pathsIn(edit, PATH_FIELDS_OF_AN_EDIT)),
      ...patches.flatMap(pathsInPatch),
    ]),
  ];
}

/** `CommandLine` is Antigravity's name for it. */
export const COMMAND_FIELDS = ["CommandLine", "command", "cmd"];

/** All of them: nobody tells us which one the tool reads, so a harmless one must not hide another. */
function readCommands(args: Fields): string[] {
  // Batch tools: `{ commands: ["npm test", { command: "npm run lint" }] }`
  const batch = Array.isArray(args.commands) ? args.commands : [];
  const inBatch = batch.map((item) => (isRecord(item) ? item.command : item));
  return [...new Set([...textsIn(args, COMMAND_FIELDS), ...inBatch].filter(isFilledText))];
}

const readCwd = (value: unknown): string | undefined => (isFilledText(value) ? value.trim() : undefined);

/** `{ toolCall: { name, args: { CommandLine, Cwd } } }` */
function readAntigravityCall(payload: Fields): ParsedHookInput {
  const toolCall = isRecord(payload.toolCall) ? payload.toolCall : {};
  const args = isRecord(toolCall.args) ? toolCall.args : {};
  const commands = readCommands(args);
  return {
    harness: "antigravity",
    toolName: typeof toolCall.name === "string" ? toolCall.name : "",
    commands,
    command: commands[0] ?? null,
    filePaths: readFilePaths(args),
    cwd: readCwd(args.Cwd ?? args.cwd) ?? readCwd(payload.cwd),
    rawArgs: args,
  };
}

/** Codex copies the format of Claude Code, and adds fields of its own. */
function sentByCodex(payload: Fields): boolean {
  return (
    typeof payload.turn_id === "string" ||
    typeof payload.codex_session_id === "string" ||
    payload.source === "codex"
  );
}

/** Codex sends the patch of `apply_patch` in `command`, the same field as a shell command. */
function isPatchCall(toolName: string, args: Fields): boolean {
  return (
    toolName === "apply_patch" ||
    (typeof args.command === "string" && /^\s*\*\*\* Begin Patch/.test(args.command))
  );
}

/** `{ tool_name, tool_input: { command }, permission_mode, cwd }` */
function readClaudeOrCodexCall(payload: Fields, forcedHarness?: HarnessKind): ParsedHookInput {
  const [toolName = ""] = textsIn(payload, ["tool_name", "toolName"]);
  const args = [payload.tool_input, payload.toolInput].find(isRecord) ?? {};
  // An input that is only text can only be a patch
  const barePatch = typeof payload.tool_input === "string" ? payload.tool_input : null;
  const commands = barePatch !== null || isPatchCall(toolName, args) ? [] : readCommands(args);
  return {
    harness: forcedHarness ?? (sentByCodex(payload) ? "codex" : "claude"),
    toolName,
    commands,
    command: commands[0] ?? null,
    filePaths: barePatch === null ? readFilePaths(args) : pathsInPatch(barePatch),
    ...(typeof payload.permission_mode === "string" && { permissionMode: payload.permission_mode }),
    cwd: readCwd(payload.cwd),
    rawToolInput: args,
  };
}

export function parseHookInput(payload: unknown, forcedHarness?: HarnessKind): ParsedHookInput {
  if (!isRecord(payload)) {
    return { harness: forcedHarness ?? "claude", toolName: "", commands: [], command: null, filePaths: [] };
  }
  return forcedHarness === "antigravity" || isRecord(payload.toolCall)
    ? readAntigravityCall(payload)
    : readClaudeOrCodexCall(payload, forcedHarness);
}

/** The shell that will run the command. */
export function inferShellFlavor(
  harness: HarnessKind,
  platform: NodeJS.Platform = process.platform,
  toolName = "",
): ShellFlavor {
  // Claude Code has a separate PowerShell tool (on by default on Windows for most accounts)
  if (toolName.toLowerCase() === "powershell") return "powershell";
  // Its Bash tool uses Git Bash on Windows
  if (harness === "claude") return "bash";
  return platform === "win32" ? "powershell" : "bash";
}
