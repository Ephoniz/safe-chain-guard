# Changelog

## 0.5.0

If you use 0.3.0 or older, update. A global install needs no reinstall of the hooks, but run `safe-chain-guard doctor` afterwards: it finds more now.

### Security
The whole code was reviewed again, and compared with real bash, dash and PowerShell. That found more ways around the guard, all closed now:
- Text past an internal limit was not looked at, and some long commands took longer than the hook timeout, after which Codex carries on. Now everything is read within a fixed amount of work, or refused.
- Comments, heredocs, quotes and substitutions end where bash, PowerShell or cmd end them.
- `cd`, variables, pipes and scripts behind another program (`timeout`, `xargs`, `Invoke-Expression`) are followed to installs and to protected files.
- Shortened options, and more npm, pnpm, yarn and pip settings that change the registry, also behind other options and through `python -m pip`.
- Inline Python, Node, Perl, Ruby and PHP code is read by what it does: start a program, or change a file.
- Tool calls with more than one command, or with a command that is not text.
- `doctor` said "pass" when hooks were turned off with `disableAllHooks`, when a hook did not cover every tool, when a settings file could not be read, and when a shim was missing or replaced.

### Fixed
- Fewer false alarms. These run now: `timeout 300 npm ci`, `npm ci | tee log.txt`, `find / -exec grep`, `find / -name npm`, PowerShell text that mentions `npm install`, reading a protected file with `bash -c`, copying to a network share, and code that only edits text about installs.
- An install after a virtualenv activation on its own line.
- `install` stops with one clear sentence when a settings file is broken or an option is unknown, before it changes anything. A linked settings file stays a link.

### Changed
- `check` gives the same answer as the hook, also for commands that must run alone. With `--harness` it shows what that agent is told.
- An unknown `--mode` in a hook now means `safe`. Before, a typo gave the weakest mode.
- `doctor` can fail on computers where it passed before. It says what to do.
- Some rules are gone that only an expert attacker would run into, to keep the code readable. The README says what the guard is for.
- The library exports less, and some fields of `check` have clearer names (`installsAlone`, `isPlainInstall`).

### For contributors
- The code is split into small files with one job each, and a linter limits how complex a function may be. [CONTRIBUTING.md](CONTRIBUTING.md) has a map.
- `npm run compare` shows every answer that changed between two versions.

## 0.4.0

Never published on its own: 0.5.0 includes it.

### Changed
- Installs follow the permission mode of the agent instead of always asking.
  - Claude Code: no prompt in `bypassPermissions`. In `auto`, plain registry installs run, and Claude Code's own review decides on the rest (`npx`, `uv run`, git packages). Other modes still ask.
  - Codex: `npx`, `uv run`, git packages, pipes and virtualenvs are no longer denied. 0.3.0 assumed that a hook's `allow` skipped Codex's approval. It does not: Codex applies its own approval and sandbox settings to the rewritten command.
  - Antigravity: its own permission settings decide.
- What was denied is still denied in every mode.

### Added
- `install --mode safe`: always asks before anything Safe Chain cannot check in full (`npx`, `uv run`, git packages), even when the agent runs without prompts. Denied on Codex, whose hooks cannot ask. In a terminal, `install` asks which mode you want.
- `install` rejects an unknown `--mode`. Before, a typo installed the default mode.
- `npm run mutate` puts small bugs in the code, one at a time, and lists the ones that no test notices.

### Security
- Installs started with Claude Code's Monitor tool are denied. Claude Code ignores rewritten commands there, so Safe Chain never saw them.
- A protected path padded with `/./` past 4,096 characters was not recognized.
- Codex: `powershell -NoExit -File script.ps1` leaves a shell open and is denied, like other interactive shells.

## 0.3.0

**Upgrading:** run `safe-chain-guard install --all` again (or only the agents you use) and approve the two Codex hooks with `/hooks`.

A security review of 0.2.0 found ways around the guard. If you use 0.2.0, update.

### Security
- New command reader for bash, PowerShell and cmd. Comments, heredocs, `$'...'`, escaped quotes and PowerShell's typographic quotes could hide an install from the old one, or make Codex approve a second command.
- Codex: `allow` is now only for plain registry installs. `npx`, `uv run`, git and URL packages, and options that run or write something else are denied.
- Codex: file edits made with `apply_patch`, including moves, are checked. 0.2.0 did not read them.
- Codex: interactive shells are denied, since later input does not reach the hooks.
- Shell commands get the same file protection as edit tools: `sed -i`, `ln`, `cd` into the folder, `find -delete`, links, wildcards and Windows path aliases.
- `~/.codex/config.toml`, `~/.aikido`, `bunfig.toml` and other registry files are protected.
- Registry, proxy, `NODE_OPTIONS` and Safe Chain settings cannot be changed around an install.
- Installs behind options, aliases and unknown wrappers are recognized (`pnpm -w add`, `poetry sync`, `setsid npm install`).
- A very long or deeply nested command could outlast the hook timeout. Commands that cannot be read in time are denied.
- `doctor` no longer starts programs from the current folder on Windows.

### Fixed
- Writing a file or a commit message that mentions `npm install` is no longer denied.
- Reinstalling keeps strict mode, the permissions of the settings file, and other hooks in the same group.

### Added
- `npm run fuzz` also runs the rewritten commands, checks what Codex would approve, and covers PowerShell.

## 0.2.0

**Upgrading from 0.1.0:** run `safe-chain-guard install --all` again (or only the agents you use), then approve the two Codex hooks with `/hooks`. The old Claude hook does not cover PowerShell and the old Codex hook does not start on Windows; `doctor` reports both.

### Security
- Claude Code: cover the PowerShell and Monitor tools. 0.1.0 only matched `Bash`, so installs run through PowerShell skipped the guard.
- Claude Code: hooks now block the command if the guard crashes or times out (`onFailure: "block"`, Claude Code 2.1.295+).
- Codex on Windows: the hook command was a PowerShell syntax error, so the hook never ran and Codex carried on without it.
- Redirections no longer hide a package manager from the parser (`>log npm install x`, `npm >log install x`).
- Codex: installs that write to a file (`npm install x > ~/.bashrc`) are no longer returned as `allow`.
- Activating a virtualenv after the Safe Chain prefix, or in strict mode, no longer counts as protected: the virtualenv's `pip` would win.

### Fixed
- `npm install x 2>&1 | tail` was denied as a compound command.
- `source .venv/bin/activate && pip install x` is now wrapped instead of denied, and a direct `.venv/bin/pip` gets a usable suggestion.
- Reinstalling from a clone in a folder with another name duplicated the hooks, and uninstall did not find them.
- PowerShell on Linux and macOS used `;` instead of `:` in `PATH`.

### Added
- `npm run fuzz`: compares the parser with real bash and dash.

## 0.1.0

Initial release.
