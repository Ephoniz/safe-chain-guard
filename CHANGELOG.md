# Changelog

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
