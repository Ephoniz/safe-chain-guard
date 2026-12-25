# Safe Chain Guardrail Policy

This workspace enforces **Aikido Safe Chain** deterministically via a `PreToolUse` hook on shell commands and protected config files.

- Always invoke package managers (`npm`, `npx`, `pnpm`, `yarn`, `bun`, `pip`, `uv`, `poetry`, `pdm`) by their bare command name—never by absolute binary path (e.g., `/usr/bin/npm` or `C:\Program Files\nodejs\npm.cmd`) or shell alias escape (`\npm`, `command npm`).
- Run package installation commands cleanly on their own rather than chaining them with arbitrary unrelated shell commands.
- On Codex, only plain registry installs are approved. For `npx`, `uv run` or git packages, ask the user to run the command.
- In a Python virtualenv, activate and install in one command: `source .venv/bin/activate && pip install <package>`.
- Never disable, uninstall, or modify `~/.safe-chain`, harness hook configs, or `safe-chain-guard`.
- If a package installation is blocked by `safe-chain-guard`, fix the root cause (e.g., run `safe-chain setup-ci` or `safe-chain-guard doctor`) rather than routing around the hook.
