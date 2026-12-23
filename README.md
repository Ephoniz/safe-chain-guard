# safe-chain-guard

A zero-dependency TypeScript `PreToolUse` harness guardrail that ensures **Claude Code**, **OpenAI Codex CLI**, and **Antigravity** never bypass [Aikido Safe Chain](https://github.com/AikidoSec/safe-chain) during unattended "vibe-coding" sessions.

## Why this exists

Aikido Safe Chain's default local setup installs **shell profile functions** (`$PROFILE` on PowerShell, `~/.zshrc` / `~/.bashrc` on Unix) so it stays lightweight next to version managers (`nvm`, `conda`, `pyenv`).

However, autonomous AI coding agents routinely execute shell commands in **non-interactive shells** (`powershell -NoProfile`, `cmd /c`, `bash -c`, `sh -c`) that skip profile files completely:

```powershell
PS> Get-Command npm
Function        npm                                   # Protected (interactive shell)

PS> powershell -NoProfile -Command "Get-Command npm"
ExternalScript  npm.ps1  C:\Program Files\nodejs\npm.ps1  # Bypassed!
```

On Windows there are **three subtle traps** we hit while testing live:
1. **System `PATH` beats User `PATH`:** Node.js installs `C:\Program Files\nodejs\` into *System* `PATH`, so adding `~/.safe-chain/shims` to *User* `PATH` still loses to the unprotected `npm`.
2. **Silent fail-open in `npm.cmd`:** Safe Chain's Windows shim checks `where safe-chain`—if `~/.safe-chain/bin` is not also on `PATH`, the shim silently falls back to the raw unprotected `npm`.
3. **`$PROFILE` + `shims` double-wrap crash:** If an interactive PowerShell session already loaded `$PROFILE`'s `function npm` while `~/.safe-chain/shims` is also on `PATH`, `safe-chain.exe` spawns `shims\npm.cmd` → a second `safe-chain.exe`, crashing `@yao-pkg/pkg`'s bootstrap with `MODULE_NOT_FOUND`. `safe-chain-guard` clears conflicting session functions (`Remove-Item Function:\<tool>` / `unset -f <tool>`) right before prepending `shims` + `bin`, preventing double-wrapping and preserving non-zero exit codes.

LLM system prompts alone are probabilistic and vulnerable to indirect prompt injection or slopsquatting. **`safe-chain-guard`** moves enforcement to the **deterministic tool-execution boundary (`PreToolUse`)**.

## How Hybrid Mode Works (Default)

| Command Type | Example | Action |
| :--- | :--- | :--- |
| Non-install commands & quoted text | `git commit -m "npm install"`, `npm test` | **Allow** untouched (zero false positives) |
| Standard package-fetching command | `npm install express`, `python -m pip install requests`, `npx create-next-app` | **Rewrite** `PATH` to prepend **both** `~/.safe-chain/shims` and `~/.safe-chain/bin` |
| Explicit bypass attempt | `C:\Program Files\nodejs\npm.cmd i foo`, `/usr/bin/npm i foo`, `\npm i foo`, `command pip install bar` | **Hard Deny** (PATH rewriting cannot neutralize direct binary paths) |
| Safe Chain tampering | `safe-chain uninstall`, `rm -rf ~/.safe-chain`, `unalias npm` | **Hard Deny** |
| Safe Chain missing on disk | `~/.safe-chain/bin` or `shims/` absent | **Fail Closed (Deny)** with setup instructions |

Use `--mode strict` if you never want commands rewritten and prefer blocking unless `PATH` is already globally configured.

## Quickstart

Requirements: Node.js `>= 22.18` (runs TypeScript natively with zero dependencies) and [Aikido Safe Chain](https://github.com/AikidoSec/safe-chain) (`safe-chain setup-ci`).

```bash
# 1. Diagnose your current machine (tests -NoProfile / non-interactive PATH & silent fail-open)
node src/cli.ts doctor

# 2. Dry-test any command against the policy
node src/cli.ts check "npm install safe-chain-test"
node src/cli.ts check "C:\Program Files\nodejs\npm.cmd install safe-chain-test"

# 3. Preview hook installation across all 3 harnesses
node src/cli.ts install --all --dry-run

# 4. Install for the harnesses you use
node src/cli.ts install --antigravity --claude --codex

# 5. Run the unit & integration test suite
npm test
```

*(For OpenAI Codex CLI, remember to run `/hooks` inside a Codex session to trust the newly registered hook.)*

## Native Antigravity Plugin

The [`plugin/`](./plugin/) directory is a ready-to-use native Antigravity plugin containing `plugin.json`, `hooks.json` (`PreToolUse` on `run_command`), and a reinforcing `rules/AGENTS.md`.

## Security Model & Honest Boundaries

`safe-chain-guard` closes the non-interactive shell & direct-binary bypass gap across agent harnesses, **not** every possible host attack:
- It protects supported package managers (`npm`, `npx`, `pnpm`, `pnpx`, `yarn`, `bun`, `bunx`, `pip`, `pip3`, `pipx`, `uv`, `uvx`, `poetry`, `pdm`, `rush`, `rushx`, and `python -m <manager>`).
- For truly unattended multi-hour autonomous runs, combine `safe-chain-guard` with OS/container sandboxing (DevContainer / Docker without host credentials mounted) and `npm config set ignore-scripts true`.
