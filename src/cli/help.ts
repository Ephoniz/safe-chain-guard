/** What `--help` prints. */
const POLICY_FLAGS =
  "[--harness antigravity|claude|codex] [--mode hybrid|safe|strict] [--shell powershell|bash]";
const TARGET_FLAGS = "(--antigravity | --claude | --codex | --all)";

export const HELP = `safe-chain-guard — Deterministic PreToolUse guardrail for Aikido Safe Chain

Usage:
  safe-chain-guard hook ${POLICY_FLAGS}
      Reads a PreToolUse hook JSON payload from stdin and writes the decision JSON to stdout.

  safe-chain-guard check "<command>" ${POLICY_FLAGS}
      Dry-run policy evaluation on a shell command and print the decision.

  safe-chain-guard doctor [--json]
      Check Safe Chain binary, shims, POSIX Git Bash shims, non-interactive PATH, and live hooks.

  safe-chain-guard install ${TARGET_FLAGS} [--mode hybrid|safe|strict] [--dry-run]
      Idempotently install PreToolUse shell + file-protection hooks into selected agent harness configs.

  safe-chain-guard uninstall ${TARGET_FLAGS} [--dry-run]
      Remove safe-chain-guard entries from selected agent harness configs.
`;
