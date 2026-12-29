import os from "node:os";
import {
  formatDenyOutput,
  formatHookOutput,
  inferShellFlavor,
  parseHookInput,
  UnreadableCall,
} from "../harnesses.ts";
import { mentionsPackageManager } from "../parser/names.ts";
import { answerAgent, detectSafeChainInstall, evaluateCommand, evaluateFileWrite } from "../policy.ts";
import type { HarnessKind, ParsedHookInput, PolicyDecision } from "../types.ts";
import { parseHarness, parseMode, parseShell } from "./arguments.ts";

/** What the agent reads. Null when the guard has nothing to say about the tool call. */
type HookOutput = Record<string, unknown> | null;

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
    const decision = evaluate(command);
    if (decision.action === "allow") continue;
    if (decision.action === "deny") return formatDenyOutput(input.harness, decision.reason);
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
  const mode = parseMode(args);
  const context = { guardRootDir, nodeExecPath: process.execPath, homeDir, cwd: input.cwd };
  const [firstCommand] = input.commands;

  // A tool can change a file and run a command in one call: neither may hide the other
  if (input.filePaths.length > 0) {
    const decision = evaluateFileWrite(input.filePaths, context);
    if (decision.action === "deny") return formatDenyOutput(input.harness, decision.reason);
  } else if (input.toolName === "apply_patch") {
    return deny(input.harness, "Denied: could not read any file path from this patch.");
  }
  if (firstCommand === undefined) return null;

  const shell = parseShell(args) ?? inferShellFlavor(input.harness, process.platform, input.toolName);
  const safeChainInfo = detectSafeChainInstall(homeDir, process.platform);
  const evaluate = (command: string): PolicyDecision =>
    evaluateCommand(command, { mode, shell, safeChainInfo, ...context });

  const { commands = null } = input.rawArgs ?? input.rawToolInput ?? {};
  if (commands !== null || input.commands.length > 1) return answerBatch(input, evaluate);
  return formatHookOutput(input, answerAgent(input, evaluate(firstCommand), mode));
}

/** The answer to a tool call, given as the JSON text that the agent sends. */
export function answerPayload(rawPayload: string, args: string[], guardRootDir: string): HookOutput {
  const harness = parseHarness(args);
  let payload: unknown;
  try {
    payload = JSON.parse(rawPayload);
  } catch {
    // Not a tool call that we can read. Silence lets it run, so be careful when it is about packages
    if (!mentionsPackageManager(rawPayload) && !/safe-chain/i.test(rawPayload)) return null;
    return deny(
      harness ?? "claude",
      "Denied: malformed PreToolUse JSON payload referencing a package manager.",
    );
  }
  try {
    return answerToolCall(parseHookInput(payload, harness), args, guardRootDir);
  } catch (err) {
    if (err instanceof UnreadableCall) return deny(harness ?? "claude", `Denied: ${err.message}`);
    throw err;
  }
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
