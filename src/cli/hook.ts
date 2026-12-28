import os from "node:os";
import { formatDenyOutput, formatHookOutput, inferShellFlavor, parseHookInput } from "../harnesses.ts";
import { detectSafeChainInstall, evaluateCommand, evaluateFileWrite } from "../policy.ts";
import { ALL_PACKAGE_MANAGERS } from "../tools.ts";
import type { HarnessKind, ParsedHookInput, PolicyDecision } from "../types.ts";
import { parseHarness, parseMode, parseShell } from "./arguments.ts";

/** What the agent reads. Null when the guard has nothing to say about the tool call. */
type HookOutput = Record<string, unknown> | null;

/** Also with a version at the end: `pip312`. */
const PACKAGE_MANAGER_NAME = new RegExp(
  `\\b(?:${[...ALL_PACKAGE_MANAGERS, "safe-chain"].join("|")})\\d*\\b`,
  "i",
);

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    process.stdin.on("data", (chunk: Buffer) => chunks.push(chunk));
    process.stdin.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    process.stdin.on("error", () => resolve(""));
  });
}

const deny = (harness: HarnessKind, reason: string): HookOutput =>
  formatDenyOutput(harness, `[safe-chain-guard] ${reason}`);

/**
 * Batch tools run several commands in one call (`mcp_agy-fast_fast_run_checks`). There is no single
 * command line to rewrite in them, so one command that needs more than a plain "yes" stops them all.
 */
function answerBatch(input: ParsedHookInput, evaluate: (command: string) => PolicyDecision): HookOutput {
  for (const command of input.commands) {
    const { action, reason } = evaluate(command);
    if (action === "allow") continue;
    if (action === "deny") {
      const fallback = "[safe-chain-guard] Blocked command inside batch shell tool.";
      return formatDenyOutput(input.harness, reason ?? fallback);
    }
    return deny(
      input.harness,
      `Blocked package install inside batch shell tool ('${command}'): ` +
        "run package installs via run_command so safe-chain-guard can wrap PATH safely.",
    );
  }
  return null;
}

function answerToolCall(input: ParsedHookInput, args: string[], guardRootDir: string): HookOutput {
  const homeDir = os.homedir();
  const context = { guardRootDir, nodeExecPath: process.execPath, homeDir, cwd: input.cwd };
  const [firstCommand] = input.commands;

  // A tool can change a file and run a command in one call: neither may hide the other
  if (input.filePaths.length > 0) {
    const decision = evaluateFileWrite(input.filePaths, context);
    if (decision.action === "deny" || firstCommand === undefined) return formatHookOutput(input, decision);
  } else if (input.toolName === "apply_patch") {
    return deny(input.harness, "Denied: could not read any file path from this patch.");
  }
  if (firstCommand === undefined) return null;

  const mode = parseMode(args);
  const shell = parseShell(args) ?? inferShellFlavor(input.harness, process.platform, input.toolName);
  const safeChainInfo = detectSafeChainInstall(homeDir, process.platform);
  const evaluate = (command: string): PolicyDecision =>
    evaluateCommand(command, { mode, shell, safeChainInfo, ...context });

  const isBatch = input.commands.length > 1 || Array.isArray(input.rawArgs?.commands);
  return isBatch ? answerBatch(input, evaluate) : formatHookOutput(input, evaluate(firstCommand), mode);
}

/** The answer to a tool call, given as the JSON text that the agent sends. */
export function answerPayload(rawPayload: string, args: string[], guardRootDir: string): HookOutput {
  const harness = parseHarness(args);
  let payload: unknown;
  try {
    payload = JSON.parse(rawPayload);
  } catch {
    // Not a tool call that we can read. Silence lets it run, so be careful when it is about packages
    if (!PACKAGE_MANAGER_NAME.test(rawPayload)) return null;
    return deny(
      harness ?? "claude",
      "Denied: malformed PreToolUse JSON payload referencing a package manager.",
    );
  }
  return answerToolCall(parseHookInput(payload, harness), args, guardRootDir);
}

/** `safe-chain-guard hook`: reads a tool call from stdin and writes the decision to stdout. */
export async function runHookCommand(args: string[], guardRootDir: string): Promise<void> {
  let output: HookOutput;
  try {
    const rawPayload = (await readStdin()).trim();
    output = rawPayload ? answerPayload(rawPayload, args, guardRootDir) : null;
  } catch (err) {
    // An agent carries on when its hook crashes, so an error inside the guard must be a denial
    const message = err instanceof Error ? err.message : String(err);
    output = deny(parseHarness(args) ?? "claude", `Fail-closed due to internal hook error: ${message}`);
  }
  if (output !== null) process.stdout.write(`${JSON.stringify(output)}\n`);
}
