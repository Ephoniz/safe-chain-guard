// Behaviour comparison: does this version decide exactly what another one decided?
//
// A refactoring must not change any answer, and passing tests do not prove that. This feeds the same
// inputs to both versions and stops at the first differences: every command found in the tests, and
// variations of them (joined, cut, with quotes and operators in odd places).
//
// Usage: npm run compare -- <git ref | folder with a dist/> [--inputs 40000] [--seed 1]
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { seeded } from "./random.mjs";

const root = path.resolve(import.meta.dirname, "..");
const flag = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? Number(process.argv[i + 1]) : fallback;
};
const reference = process.argv[2];
if (!reference || reference.startsWith("--")) {
  console.error("Usage: npm run compare -- <git ref | folder with a dist/> [--inputs 40000] [--seed 1]");
  process.exit(2);
}
const inputs = flag("inputs", 40_000);
const seed = flag("seed", 1);

const tsc = path.join(root, "node_modules", "typescript", "bin", "tsc");
function build(folder) {
  const config = fs.existsSync(path.join(folder, "tsconfig.build.json"))
    ? "tsconfig.build.json"
    : "tsconfig.json";
  execFileSync(process.execPath, [tsc, "-p", config], { cwd: folder, stdio: "inherit" });
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "scg-compare-"));
process.on("exit", () => fs.rmSync(temp, { recursive: true, force: true }));

/** Folder of the other version: as given, or built from a git ref. */
function prepareReference() {
  if (fs.existsSync(path.join(reference, "dist", "policy.js"))) return path.resolve(reference);
  const folder = path.join(temp, "reference");
  fs.mkdirSync(folder);
  const archive = path.join(temp, "reference.tar");
  execFileSync("git", ["archive", "--output", archive, reference], { cwd: root });
  execFileSync("tar", ["-xf", archive, "-C", folder]);
  fs.symlinkSync(path.join(root, "node_modules"), path.join(folder, "node_modules"), "junction");
  build(folder);
  return folder;
}

async function load(folder) {
  const names = ["lexer", "parser", "tools", "protected", "policy", "harnesses", "installer"];
  const modules = await Promise.all(
    names.map((n) => import(pathToFileURL(path.join(folder, "dist", `${n}.js`)).href)),
  );
  return Object.fromEntries(names.map((n, i) => [n, modules[i]]));
}

/** Every text in the tests: commands, paths, options. The newest cases are the most useful ones. */
function readCorpus() {
  const found = new Set();
  const folder = path.join(root, "test");
  const files = fs.readdirSync(folder, { recursive: true }).filter((name) => name.endsWith(".ts"));
  for (const name of files) {
    const source = ts.createSourceFile(
      name,
      fs.readFileSync(path.join(folder, name), "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const visit = (node) => {
      if (ts.isStringLiteralLike(node) && node.text.trim() && node.text.length < 2000) found.add(node.text);
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return [...found].sort();
}

const { below, pick } = seeded(seed);

const JOINTS = [" && ", "; ", " | ", " || ", "\n", " & ", " ", "", " > ", " 2>&1 ", " |& ", "\r\n"];
const SPLINTERS = [
  "'",
  '"',
  "\\",
  "`",
  "$",
  "$(",
  ")",
  "(",
  "{",
  "}",
  "#",
  " # ",
  "<<E\n",
  "\nE\n",
  "<<<",
  "<(",
  "$'",
  "${a:-",
  "*",
  "?",
  "[",
  "=",
  ",",
  "~",
  "@",
  "%",
  "^",
  "!",
  "-",
  "--",
  "/",
  "\n",
  "\t",
  "`\n",
  "\\\n",
  "@'\n",
  "\n'@",
  "<#",
  "#>",
  "\u2019",
  "\u201c",
  "\u2013",
  "\u00a0",
  "& ",
  ". ",
  "$x = ",
  "sudo ",
  "env ",
  "command ",
  "time ",
  "A=1 ",
  "bash -c ",
  "cmd /c ",
  "powershell -c ",
  "eval ",
  "iex ",
  "npm ",
  "npm install x",
  "npx ",
  "pip ",
  "uv run ",
  "~/.codex/hooks.json",
  "~/.safe-chain/x",
  "2>",
  ">>",
  "&>",
  ";;",
  "0",
  "-g ",
  "--registry=x ",
];

function vary(corpus) {
  let text = pick(corpus);
  for (let n = below(4); n > 0; n--) {
    const at = below(text.length + 1);
    const kind = below(6);
    if (kind === 0) text = text + pick(JOINTS) + pick(corpus);
    else if (kind === 1) text = pick(corpus) + pick(JOINTS) + text;
    else if (kind === 2) text = text.slice(0, at) + text.slice(at + 1 + below(4));
    else if (kind === 3) text = text.slice(0, at) + pick(corpus).slice(0, 1 + below(20)) + text.slice(at);
    else text = text.slice(0, at) + pick(SPLINTERS) + text.slice(at);
  }
  return text.slice(0, 3000);
}

// The paths do not exist, and at least one platform is always a foreign one
const SHIMS = [
  "bun",
  "bunx",
  "npm",
  "npx",
  "pip",
  "pip3",
  "pipx",
  "pnpm",
  "poetry",
  "python",
  "python3",
  "uv",
  "uvx",
  "yarn",
];
const unixInfo = {
  hasBinary: true,
  hasShims: true,
  hasPosixShims: false,
  availableShims: SHIMS,
  binDir: "/home/pam/.safe-chain/bin",
  shimsDir: "/home/pam/.safe-chain/shims",
  posixShimsDir: "/home/pam/.safe-chain/posix-shims",
};
const windowsInfo = {
  hasBinary: true,
  hasShims: true,
  hasPosixShims: true,
  availableShims: SHIMS,
  posixShims: SHIMS.slice(2),
  binDir: "C:\\Users\\Pam\\.safe-chain\\bin",
  shimsDir: "C:\\Users\\Pam\\.safe-chain\\shims",
  posixShimsDir: "C:\\Users\\Pam\\.safe-chain\\posix-shims",
};
const unix = {
  homeDir: "/home/pam",
  cwd: "/work/app",
  guardRootDir: "/opt/guard",
  nodeExecPath: "/opt/node/bin/node",
  safeChainInfo: unixInfo,
};
const windows = {
  homeDir: "C:\\Users\\Pam",
  cwd: "D:\\work",
  guardRootDir: "D:\\npm\\guard",
  nodeExecPath: "C:\\node\\node.exe",
  safeChainInfo: windowsInfo,
};
const SETUPS = [
  { ...unix, platform: "linux", shell: "bash" },
  { ...unix, platform: "darwin", shell: "bash" },
  { ...windows, platform: "win32", shell: "powershell" },
  { ...windows, platform: "win32", shell: "bash" },
  { ...unix, platform: "linux", shell: "bash", mode: "strict", pathAlreadyProtected: true },
  {
    ...windows,
    platform: "win32",
    shell: "powershell",
    mode: "strict",
    envPath: "C:\\Users\\Pam\\.safe-chain\\shims;C:\\Users\\Pam\\.safe-chain\\bin",
  },
  { ...unix, platform: "linux", shell: "bash", safeChainInfo: { ...unixInfo, hasBinary: false } },
  { ...windows, platform: "win32", shell: "bash", safeChainInfo: { ...windowsInfo, hasPosixShims: false } },
];
const TOOLS = [
  "npm",
  "npx",
  "pnpm",
  "yarn",
  "bun",
  "rush",
  "pip",
  "pip3",
  "uv",
  "poetry",
  "pdm",
  "pipx",
  "cargo",
];
const FIELDS = [
  "command",
  "cmd",
  "CommandLine",
  "file_path",
  "TargetFile",
  "path",
  "patch",
  "input",
  "commands",
  "edits",
  "Cwd",
  "description",
];

function payload(text, other) {
  const args = {};
  for (let n = 1 + below(3); n > 0; n--) {
    const field = pick(FIELDS);
    if (field === "commands") args[field] = [{ command: text }, other, null, { command: 7 }];
    else if (field === "edits") args[field] = [{ path: text }, { file_path: other }, 7];
    else args[field] = pick([text, text, other, 7, " "]);
  }
  const mode = pick([undefined, "default", "auto", "bypassPermissions", "plan"]);
  const tool = pick(["Bash", "PowerShell", "Monitor", "apply_patch", "Write", "run_command"]);
  if (below(3) === 0) return { toolCall: { name: tool, args }, cwd: "/work" };
  return {
    tool_name: tool,
    tool_input: args,
    permission_mode: mode,
    cwd: pick(["/work", " ", undefined]),
    ...(below(4) === 0 && { turn_id: "t" }),
  };
}

/** One question for both versions. Everything random is decided here, before either one answers. */
function question(corpus, index) {
  const text = index < corpus.length ? corpus[index] : vary(corpus);
  const other = pick(corpus);
  const setup = pick(SETUPS);
  const words = text.split(/\s+/).filter(Boolean);
  const tool = pick(TOOLS);
  const data = payload(text, other);
  const harness = pick([undefined, "claude", "codex", "antigravity"]);
  const mode = pick(["hybrid", "safe"]);
  return {
    text,
    ask: {
      "lexer.lex bash": (m) => m.lexer.lex(text, "bash"),
      "lexer.lex powershell": (m) => m.lexer.lex(text, "powershell"),
      "lexer.lex cmd": (m) => m.lexer.lex(text, "cmd"),
      "parser.analyzeCommand": (m) =>
        m.parser.analyzeCommand(text, setup.shell, { ...setup, ...setup.safeChainInfo }),
      "parser.analyzeCommand, nothing known": (m) =>
        m.parser.analyzeCommand(text, setup.shell, {
          platform: setup.platform,
          homeDir: setup.homeDir,
          cwd: setup.cwd,
        }),
      "policy.evaluateCommand": (m) => m.policy.evaluateCommand(text, setup),
      "policy.evaluateFileWrite": (m) => m.policy.evaluateFileWrite([text, other], setup),
      "policy.wrapped": (m) => {
        const first = m.policy.evaluateCommand(text, setup);
        return first.rewrittenCommand ? m.policy.evaluateCommand(first.rewrittenCommand, setup) : null;
      },
      "protected.classifyPath": (m) => [
        m.protected.classifyPath(text, setup),
        m.protected.classifyPath(text, setup, { glob: true }),
      ],
      tools: (m) => [
        m.tools.detectSubcommand(tool, words),
        m.tools.detectSubcommand(tool, words, true),
        m.tools.subcommandIndex(tool, words),
        m.tools.findUnsafeInstallFlag(tool, words),
        m.tools.changesRegistryConfig(tool, words),
        m.tools.hasPlainArguments(tool, words),
        m.tools.findNonRegistrySource(words),
        m.tools.isHelpOrVersionOnly(words),
        m.tools.isUnsafeInstallVariable(words[0] ?? "", words[1] ?? ""),
      ],
      harnesses: (m) => {
        const parsed = m.harnesses.parseHookInput(data, harness);
        const decision = m.policy.evaluateCommand(parsed.command ?? text, setup);
        return [parsed, m.harnesses.formatHookOutput(parsed, m.policy.answerAgent(parsed, decision, mode))];
      },
      installer: (m) => [m.installer.isGuardHookCommand(text), m.installer.quotePathArg(text)],
    },
  };
}

/** Every word of the tests as the command or an option of every tool: the lists are too long for luck. */
function* wordQuestions(corpus) {
  const words = new Set(corpus.flatMap((text) => text.split(/\s+/)).filter((w) => /^[-\w.]{1,40}$/.test(w)));
  for (const word of words) {
    const calls = [
      [word],
      [word, "x"],
      [word, "add", "run", "x"],
      [word, "value", "add", "x"],
      [word, "install"],
      ["x", word],
    ];
    yield {
      text: word,
      ask: {
        "tools, word by word": (m) =>
          TOOLS.map((tool) =>
            calls.map((args) => [
              m.tools.detectSubcommand(tool, args),
              m.tools.detectSubcommand(tool, args, true),
              m.tools.subcommandIndex(tool, args),
              m.tools.hasPlainArguments(tool, args),
              m.tools.hasPlainArguments(tool, ["install", word, "x"]),
              m.tools.findUnsafeInstallFlag(tool, args),
              m.tools.changesRegistryConfig(tool, ["config", "set", ...args]),
            ]),
          ),
        "variables, word by word": (m) => m.tools.isUnsafeInstallVariable(word, "x"),
        "programs, word by word": (m) =>
          [
            "~/.codex/hooks.json",
            "~/.codex",
            "/opt/guard/x",
            "npm install x",
            "x && npm install x",
            "$p install x",
          ].map((rest) => [
            m.parser.analyzeCommand(`${word} ${rest}`, "bash", { ...SETUPS[0], ...unixInfo }),
            m.parser.analyzeCommand(`npm install x | ${word} -5`, "bash", { ...SETUPS[0], ...unixInfo }),
          ]),
      },
    };
  }
}

function* randomQuestions(corpus, total) {
  for (let i = 0; i < total; i++) yield question(corpus, i);
}

function answer(ask, modules) {
  try {
    return JSON.stringify(ask(modules)) ?? "undefined";
  } catch (error) {
    return `throws ${error instanceof RangeError ? "RangeError" : String(error)}`;
  }
}

build(root);
const [before, after] = [await load(prepareReference()), await load(root)];
const corpus = readCorpus();
const total = Math.max(inputs, corpus.length);
const time = { before: 0, after: 0 };
const differences = [];
let answers = 0;
function compare({ text, ask }) {
  for (const [name, fn] of Object.entries(ask)) {
    const start = performance.now();
    const old = answer(fn, before);
    const middle = performance.now();
    const now = answer(fn, after);
    time.before += middle - start;
    time.after += performance.now() - middle;
    answers++;
    if (old === now && / is not a function/.test(now)) {
      throw new Error(`"${name}" asks for a function that neither version has. Update this script: ${now}`);
    }
    if (old !== now) differences.push({ name, text, old, now });
  }
}
for (const questions of [wordQuestions(corpus), randomQuestions(corpus, total)]) {
  for (const next of questions) {
    if (differences.length >= 10) break;
    compare(next);
  }
}

for (const d of differences) {
  let at = 0;
  while (d.old[at] === d.now[at]) at++;
  const show = (s) => s.slice(Math.max(0, at - 60), at + 160);
  console.log(
    `\n${d.name}\n  input:  ${JSON.stringify(d.text.slice(0, 400))}\n  before: ...${show(d.old)}\n  now:    ...${show(d.now)}`,
  );
}
console.log(
  `\n${answers} answers compared for ${corpus.length} texts from the tests and ${Math.max(0, total - corpus.length)} variations (seed ${seed}).`,
);
console.log(`Time: ${Math.round(time.before)} ms before, ${Math.round(time.after)} ms now.`);
console.log(
  differences.length === 0
    ? "No differences."
    : `${differences.length} differences${differences.length === 10 ? " (stopped there)" : ""}.`,
);
process.exitCode = differences.length === 0 ? 0 : 1;
