# Safe Chain Guardrail Policy

This workspace enforces **Aikido Safe Chain** deterministically via a `PreToolUse` hook on shell commands.

- Always invoke package managers (`npm`, `npx`, `pnpm`, `yarn`, `bun`, `pip`, `uv`, `poetry`, `pdm`) by their bare command name—never by absolute binary path (e.g., `/usr/bin/npm` or `C:\Program Files\nodejs\npm.cmd`) or shell alias escape (`\npm`, `command npm`).
- Never disable, uninstall, or delete `~/.safe-chain` shims or binaries.
- If a package installation is blocked by `safe-chain-guard`, fix the root cause (e.g., run `safe-chain setup-ci` or verify with `safe-chain-guard doctor`) rather than trying to route around the hook.
