// Differential fuzzing: generate random shell lines, run them in real bash and dash with a fake
// `npm` that records its arguments, and fail if an install ran that the policy let through.
// Usage: npm run build && npm run fuzz -- [seed] [iterations]
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { evaluateCommand } from "../dist/policy.js";

const seedArg = Number(process.argv[2] ?? Date.now() % 1_000_000);
const iterations = Number(process.argv[3] ?? 3000);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "scg-fuzz-"));
const log = path.join(dir, "ran");
const bin = path.join(dir, "bin");
const work = path.join(dir, "work");
fs.mkdirSync(bin);
fs.mkdirSync(work);
fs.writeFileSync(path.join(bin, "npm"), `#!/bin/sh\necho "$@" >> '${log}'\n`, { mode: 0o755 });

const PIECES = [
  "npm", "install", "npm install x", "x", "true", "echo", " ", " ", " ", " ", "\n", "1", "-", "--prefix",
  ">", ">>", ">|", "2>", "<", "&>", "2>&1", ">&2", "/dev/null", "log", "&", "&&", ";", "|", "'>'", '">"', "\\>",
];
const info = {
  hasBinary: true, hasShims: true, hasPosixShims: false, availableShims: ["npm"],
  binDir: "/s/bin", shimsDir: "/s/shims", posixShimsDir: "/s/posix-shims",
};

let state = seedArg;
const random = () => (state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const shells = ["bash", "dash"].filter((sh) => spawnSync(sh, ["-c", "true"]).status === 0);
if (shells.length === 0) throw new Error("Needs bash or dash on PATH");

const missed = new Set();
let installs = 0;
for (let i = 0; i < iterations; i++) {
  let command = "";
  for (let n = 3 + Math.floor(random() * 8); n > 0; n--) command += PIECES[Math.floor(random() * PIECES.length)];
  if (!command.includes("npm")) continue;
  for (const shell of shells) {
    fs.writeFileSync(log, "");
    spawnSync(shell, ["-c", `${command}\nwait`], {
      cwd: work, input: "", timeout: 3000, env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
    const ran = fs.readFileSync(log, "utf8").split("\n");
    if (!ran.some((line) => /^(?:--prefix \S+ )?install(?: |$)/.test(line))) continue;
    installs++;
    const { action } = evaluateCommand(command, { platform: "linux", shell: "bash", safeChainInfo: info });
    if (action === "allow") missed.add(`${shell}: ${JSON.stringify(command)}`);
  }
}

console.log(`seed ${seedArg}: ${installs} real installs in ${shells.join(" + ")}, ${missed.size} missed`);
for (const line of missed) console.log(`  ${line}`);
process.exitCode = missed.size > 0 || installs === 0 ? 1 : 0;
