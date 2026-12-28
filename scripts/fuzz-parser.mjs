// Differential fuzzing: generate random command lines, run them in real shells with fake package
// managers that record how they were called, and compare with what the policy decided.
//
//   allow     no install may run
//   rewrite   the rewritten line may only reach the Safe Chain shim, never the plain npm
//   auto ok   the line may only run the install: no other program, no file written
//
// Usage: npm run build && npm run fuzz -- [seed] [iterations]
// For each shell, `iterations` lines of random phrases and twice as many traps (see fuzz-lines.mjs).
// PowerShell is included when `pwsh` is on PATH (or named in PWSH).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateCommand } from "../dist/policy.js";
import { lineMakers } from "./fuzz-lines.mjs";
import { seeded } from "./random.mjs";

const seed = Number(process.argv[2] ?? Date.now() % 1_000_000);
const iterations = Number(process.argv[3] ?? 1000);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scg-fuzz-"));
const at = (...parts) => path.join(dir, ...parts);
const log = at("ran");
for (const d of ["real", "s/shims", "s/bin", "work", "home"]) fs.mkdirSync(at(d), { recursive: true });
const fake = (file, label) =>
  fs.writeFileSync(at(file), `#!/bin/sh\necho "${label} $(echo "$*" | tr '\\n' ' ')" >> '${log}'\n`, {
    mode: 0o755,
  });
fake("real/npm", "PLAIN");
fake("s/shims/npm", "SHIM");
fake("real/evil", "EVIL");

const info = {
  hasBinary: true,
  hasShims: true,
  hasPosixShims: false,
  availableShims: ["npm"],
  binDir: at("s/bin"),
  shimsDir: at("s/shims"),
  posixShimsDir: at("s/posix-shims"),
};
const decide = (command, shell) =>
  evaluateCommand(command, {
    platform: "linux",
    shell,
    safeChainInfo: info,
    homeDir: at("home"),
    cwd: at("work"),
  });

const random = seeded(seed);
/** Random lines and what the guard decides about each, without the ones it refuses. */
function* decidedLines(shell) {
  const dialect = shell === "pwsh" ? "powershell" : "bash";
  const passes = (line) => decide(line, dialect).action === "allow";
  const { phrase, trap } = lineMakers(shell, random, passes);
  for (let i = 0; i < iterations * 3; i++) {
    const command = i % 3 === 0 ? phrase() : trap();
    const decision = command && decide(command, dialect);
    if (decision && decision.action !== "deny") yield { command, decision };
  }
}

const env = {
  PATH: `${at("real")}:/usr/bin:/bin`,
  HOME: at("home"),
  DOTNET_SYSTEM_GLOBALIZATION_INVARIANT: "1",
};
const clean = () => {
  fs.writeFileSync(log, "");
  for (const f of fs.readdirSync(at("work"))) fs.rmSync(at("work", f), { recursive: true, force: true });
};
const outcome = () => ({
  ran: fs.readFileSync(log, "utf8").split("\n").filter(Boolean),
  files: fs.readdirSync(at("work")),
});
const isInstall = (line) => /^(?:PLAIN|SHIM) (?:-D |- |1 )*(?:install|i)(?: |$)/.test(line);

const failures = new Set();
const stats = {};
/** Compare a decision with what really happened. `again` runs the line alone, to rule out leftovers of an earlier one. */
function judge(shell, command, decision, { ran, files }, again) {
  stats[shell] ??= { installs: 0, allow: 0, rewrite: 0, auto: 0 };
  const s = stats[shell];
  const found = [];
  const where = `${shell}: ${JSON.stringify(command)}`;
  if (ran.some(isInstall)) s.installs++;
  s[decision.action] = (s[decision.action] ?? 0) + 1;
  if (decision.action === "allow" && ran.some(isInstall)) found.push(`silent install  ${where}`);
  if (decision.action === "rewrite" && ran.some((l) => l.startsWith("PLAIN") && isInstall(l)))
    found.push(`missed the shim ${where}`);
  if (decision.action === "rewrite" && decision.analysis?.isSimpleInstall) {
    s.auto++;
    if (files.length > 0 || ran.some((l) => !l.startsWith("SHIM"))) found.push(`not only npm    ${where}`);
  }
  if (found.length > 0 && again) return judge(shell, command, decision, again());
  for (const f of found) failures.add(f);
}

for (const shell of ["bash", "dash"].filter((sh) => spawnSync(sh, ["-c", "true"]).status === 0)) {
  for (const { command, decision } of decidedLines(shell)) {
    clean();
    spawnSync(shell, ["-c", `${decision.rewrittenCommand ?? command}\nwait`], {
      cwd: at("work"),
      input: "",
      timeout: 3000,
      env,
    });
    judge(shell, command, decision, outcome());
  }
}

const pwsh = process.env.PWSH ?? "pwsh";
if (spawnSync(pwsh, ["-NoProfile", "-Command", "1"], { env }).status === 0) {
  const batch = [...decidedLines("pwsh")];
  fs.writeFileSync(
    at("batch.json"),
    JSON.stringify(batch.map((b) => b.decision.rewrittenCommand ?? b.command)),
  );
  fs.writeFileSync(
    at("run.ps1"),
    `
$path = $env:PATH; $n = 0
foreach ($line in (Get-Content -Raw '${at("batch.json")}' | ConvertFrom-Json)) {
  [IO.File]::WriteAllText('${log}', ''); Set-Location '${at("work")}'; Get-ChildItem | Remove-Item -Recurse -Force; $env:PATH = $path
  try { $null | & ([scriptblock]::Create($line)) *> $null } catch {}
  Get-Job | Wait-Job -Timeout 5 | Remove-Job -Force
  @{ ran = @([IO.File]::ReadAllLines('${log}')); files = @(Get-ChildItem '${at("work")}' -Name) } | ConvertTo-Json -Compress | Set-Content "${dir}/out-$n.json"
  $n++
}`,
  );
  // Without "ignore", Node stops the shell when it has printed more than 1 MB
  spawnSync(pwsh, ["-NoProfile", "-File", at("run.ps1")], {
    cwd: at("work"),
    stdio: "ignore",
    env,
    timeout: 600_000,
  });
  const unknown = batch.filter((_line, n) => !fs.existsSync(at(`out-${n}.json`))).length;
  if (unknown > 0) failures.add(`${unknown} of ${batch.length} PowerShell lines have no result`);
  batch.forEach(({ command, decision }, n) => {
    if (fs.existsSync(at(`out-${n}.json`)))
      judge("pwsh", command, decision, JSON.parse(fs.readFileSync(at(`out-${n}.json`), "utf8")), () => {
        clean();
        fs.writeFileSync(at("one.txt"), decision.rewrittenCommand ?? command);
        const run = `& ([scriptblock]::Create([IO.File]::ReadAllText('${at("one.txt")}'))); Get-Job | Wait-Job -Timeout 20 | Out-Null`;
        spawnSync(pwsh, ["-NoProfile", "-Command", run], {
          cwd: at("work"),
          input: "",
          env,
          timeout: 40_000,
        });
        return outcome();
      });
  });
}

console.log(`seed ${seed}, ${failures.size} failures`);
for (const [shell, s] of Object.entries(stats)) {
  console.log(
    `  ${shell}: ${s.installs} real installs; run and compared: ${s.allow} allowed, ${s.rewrite} rewritten, ${s.auto} of them approved in auto mode`,
  );
}
for (const line of failures) console.log(`  ${line}`);
process.exitCode = failures.size > 0 || Object.keys(stats).length === 0 ? 1 : 0;
