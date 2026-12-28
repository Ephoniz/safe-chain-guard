import { lex, type Dialect, type LexResult, type Segment, type Word } from "./lexer.ts";
import {
  classifyPath,
  defaultPathContext,
  PROTECTED_FRAGMENT,
  PROTECTED_LABEL,
  type PathContext,
  type PathHit,
} from "./protected.ts";
import {
  ALL_PACKAGE_MANAGERS,
  changesRegistryConfig,
  detectSubcommand,
  findNonRegistrySource,
  findUnsafeInstallFlag,
  isHelpOrVersionOnly,
  isSimpleInstall,
  isUnsafeInstallVariable,
  PYTHON_MODULE_MANAGERS,
  subcommandIndex,
} from "./tools.ts";
import type { BypassKind, CommandAnalysis, PackageInvocation, ParsedSegment, ShellFlavor } from "./types.ts";

const MAX_NESTING_DEPTH = 3;

/** Programs, options and arguments in one command line, heredoc text not counted. */
const MAX_WORDS = 15_000;
/** Package manager names in the arguments of one unknown program. */
const MAX_HIDDEN_CANDIDATES = 40;

/** Longer commands are refused: reading them must never take longer than the hook timeout. */
export const MAX_COMMAND_LENGTH = 100_000;

const set = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/).filter(Boolean));

const POSIX_SHELLS = set("sh bash zsh dash ash ksh mksh fish busybox");
const POWERSHELLS = set("powershell pwsh");
const EVAL_WRAPPERS = set("eval iex invoke-expression");

/** Launchers that take a program name without a readable command line. */
const OPAQUE_LAUNCHERS = set(`xargs parallel start-process saps start invoke-command icm call su script find
  set-alias sal new-alias nal alias trap watch`);

/** Programs whose only job is to run the program named in their arguments. */
const LAUNCHERS = set("exec setsid coproc flock xargs parallel builtin timeout chroot unshare systemd-run caffeinate");

const BASH_KEYWORDS = set("! if then elif else fi do done while until time");
const POWERSHELL_KEYWORDS = set("else do try catch finally return begin process end trap");
const CMD_KEYWORDS = set("do else call");

/** Directory changes allowed next to an install. */
const NAVIGATION = set("cd chdir set-location sl pushd push-location");

/** Read-only output filters allowed after `|` where a person confirms the command. */
const OUTPUT_FILTERS = set("tail head cat select-object select out-string measure-object wc more grep out-null");

/** Programs that only print or search: a package manager named in their arguments is just text. */
const INERT = set(`echo printf write-host write-output write-verbose grep egrep fgrep rg ag ack git gh glab hub cat bat
  head tail less more man tldr which where where.exe type get-command gcm hash test [ [[ jq yq ls dir ll tree stat file
  wc diff cmp touch mkdir select-string sls get-content gc get-childitem gci get-help docker podman kubectl ssh
  docker-compose brew apt apt-get dnf yum pacman apk choco winget scoop nix set-content add-content code open`);

/** Programs that read their arguments. Anything else that names a protected path is refused. */
const READERS = set(`cat bat head tail less more ls ll dir tree stat file wc diff cmp comm grep egrep fgrep rg ag ack jq yq
  md5sum sha1sum sha256sum shasum cksum realpath readlink basename dirname du df test [ [[ which where type echo printf
  export declare typeset local readonly set source . cd chdir pushd popd set-location sl push-location pop-location git
  gh code get-content gc type get-childitem gci get-item gi get-itemproperty test-path resolve-path select-string sls
  get-filehash get-acl write-host write-output format-hex docker podman if for while return compare-object
  convertfrom-json measure-object select-object`);

/** Programs that delete or move whole folders. */
const DESTROYERS = set(`rm rmdir del erase rd remove-item ri mv move move-item mi rename-item rni ren chmod chown chgrp
  icacls cacls attrib takeown unlink shred clear-content clc rsync robocopy`);

/** Programs that change the files named in their arguments. */
const MUTATORS = new Set([
  ...DESTROYERS,
  ...set(`cp copy copy-item cpi xcopy install ln link tee dd truncate touch sed perl set-content sc add-content ac
    out-file new-item ni set-item si curl wget invoke-webrequest iwr tar unzip patch`),
]);

const INTERPRETERS = /^(?:node|nodejs|deno|perl|ruby|php|lua|osascript)$/;

const PM_NAMES = String.raw`npm|npx|pnpm|pnpx|yarn|bun|bunx|pip[\d.]*|pipx|uv|uvx|poetry|pdm|rush|rushx|corepack`;
const PM_MENTION = new RegExp(String.raw`(?:^|[^\w-])(?:${PM_NAMES})(?:-cli\.js)?(?![\w-])`, "i");
/** `npm install` inside source code, also as `'npm', ['install'`. */
const CODE_RUNS_INSTALL = new RegExp(
  String.raw`(?:^|[^\w-])(?:${PM_NAMES})["'\s,\[\](]{1,12}(?:-[\w-]{1,30}["'\s,]{1,12}){0,4}(?:install|i|add|ci|exec|x|dlx|update|upgrade|download|sync|create|run)(?![\w-])`,
  "i",
);
/** Unambiguous enough to matter when the program name is unknown. */
const STRONG_VERBS = set("install ci dlx clean-install isntall");

function mentionsPackageManager(text: string): boolean {
  return PM_MENTION.test(text) || PM_MENTION.test(text.replace(/["'\\`^]/g, ""));
}

/** Kept for callers that only need words and operators. */
export interface TokenizedSegment {
  raw: string;
  tokens: string[];
  precedingOperator: string;
  /** True when output is redirected to a real file (not `2>&1`, `/dev/null` or `$null`). */
  writesToFile: boolean;
}

export function splitAndTokenize(command: string, shell: ShellFlavor = "bash"): TokenizedSegment[] {
  return lex(command, shell).segments.map((s) => ({
    raw: s.raw,
    tokens: s.words.map((w) => w.text),
    precedingOperator: s.precedingOperator,
    writesToFile: s.redirects.some((r) => r.writesFile),
  }));
}

/**
 * Extract the exact binary basename (lowercased, stripping directory & Windows exec extension,
 * preserving version numbers like `pip3.12`, `python3.12`, `py`, `corepack`).
 */
export function extractRawBinaryName(rawToken: string): string {
  const cleaned = rawToken.replace(/^\\+/, "");
  const lastSlash = Math.max(cleaned.lastIndexOf("/"), cleaned.lastIndexOf("\\"));
  const base = (lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned).toLowerCase();
  return base.replace(/\.(cmd|exe|com|ps1|bat|sh|cjs|mjs|js)$/i, "");
}

/**
 * Extract normalized lowercase executable name for policy matching:
 * - Strips `@version` suffixes (e.g. `pnpm@9` -> `pnpm`)
 * - Normalizes versioned pip binaries (`pip3.12` -> `pip3`)
 * - Maps entry-point scripts (`npm-cli.js`, `yarn-4.1.0.cjs`)
 */
export function normalizeExecutableName(rawToken: string): string {
  const base = extractRawBinaryName(rawToken).replace(/(?<=.)@[0-9a-z._-]+$/i, "");
  if (/^pip\d+(?:\.\d+)*$/.test(base)) return "pip3";
  if (base === "npm-cli" || base === "npx-cli") return base.slice(0, 3);
  if (/^yarn-(?:\d|berry|v?\d)/.test(base) || base === "yarnpkg") return "yarn";
  return base;
}

function isPythonBinary(base: string): boolean {
  return /^(?:python|pythonw|pypy|py|pyw)[\d.]*t?(?:-dbg)?$/.test(base);
}

function hasPath(text: string): boolean {
  return /[\\/]/.test(text.replace(/^\\+/, "")) || /^[a-zA-Z]:/.test(text);
}

/** Point the agent at a form that keeps the virtualenv AND goes through Safe Chain. */
function venvHint(executable: string): string {
  const match = /^(.+[\\/])(bin|scripts)[\\/](?:pip|python)[\d.]*(?:\.exe)?$/i.exec(executable);
  if (!match) return "";
  const activate =
    match[2]!.toLowerCase() === "bin"
      ? `source ${match[1]}bin/activate && `
      : `${match[1]}Scripts\\Activate.ps1; `;
  return ` For a virtualenv, activate it in the same command: '${activate}pip install <package>'.`;
}

export interface AnalyzeContext extends Partial<PathContext> {
  shimsDir?: string;
  binDir?: string;
  posixShimsDir?: string;
}

interface EnvAssignment {
  name: string;
  value: string;
}

interface Unwrapped {
  env: EnvAssignment[];
  exec: Word | null;
  args: Word[];
  aliasEscaped: boolean;
  viaSafeChain: boolean;
  viaCorepack: boolean;
  usedSudo: boolean;
  /** A prefix program (`env`, `nice`) with an option that is not understood. */
  unknownPrefix: boolean;
  /** Any prefix word was skipped. */
  prefixed: boolean;
}

function parseAssignment(text: string): EnvAssignment | null {
  const m = /^([A-Za-z_][A-Za-z0-9_]*)\+?=([\s\S]*)$/.exec(text);
  return m ? { name: m[1]!, value: m[2]! } : null;
}

const PREFIX_OPTIONS: Record<string, { flags?: RegExp; withValue?: RegExp }> = {
  env: {},
  nohup: {},
  time: { flags: /^-p$/ },
  nice: { flags: /^(?:-\d+|-n\d+|--adjustment=\d+)$/, withValue: /^-n$/ },
  ionice: { flags: /^(?:-t|-[cn]\d)$/, withValue: /^-[cn]$/ },
  stdbuf: { flags: /^-[ioe](?:L|0|\d+[KMG]?)$/ },
};

class Analyzer {
  readonly segments: ParsedSegment[] = [];
  readonly invocations: PackageInvocation[] = [];
  readonly tampering: string[] = [];
  readonly evasions: string[] = [];
  readonly warnings: string[] = [];
  depthExceeded = false;
  hasNonPackageSegment = false;
  hasUnsafeNonPackageSegment = false;
  opensInteractiveShell = false;
  /** Every segment is a bare `cd` or a plain registry install. */
  simple = true;

  private wordCount = 0;
  private readonly pathHits = new Map<string, PathHit | null>();
  private readonly riskyVariables: string[] = [];
  private pathChanged = false;
  private assignsPackageManager = false;
  private readonly ctx: AnalyzeContext;
  private readonly paths: PathContext;
  private readonly wholeCommand: string;
  private readonly wholeMentionsPm: boolean;

  constructor(command: string, ctx: AnalyzeContext) {
    this.wholeCommand = command;
    this.wholeMentionsPm = mentionsPackageManager(command);
    this.ctx = ctx;
    this.paths = defaultPathContext({
      ...(ctx.platform ? { platform: ctx.platform } : {}),
      ...(ctx.homeDir ? { homeDir: ctx.homeDir } : {}),
      cwd: ctx.cwd,
      safeChainRoot: ctx.safeChainRoot,
      guardRootDir: ctx.guardRootDir,
      nodeExecPath: ctx.nodeExecPath,
    });
  }

  private markOther(): void {
    this.hasNonPackageSegment = true;
    this.hasUnsafeNonPackageSegment = true;
    this.simple = false;
  }

  run(command: string, dialect: Dialect, depth = 0): void {
    if (depth > MAX_NESTING_DEPTH) {
      this.depthExceeded = true;
      this.markOther();
      return;
    }
    const lexed = lex(command, dialect);
    if (lexed.problems.length > 0) {
      this.simple = false;
      if (this.wholeMentionsPm) {
        this.evasions.push(`Command text could not be read safely (${lexed.problems[0]}).`);
      }
    }
    this.checkFunctions(lexed);
    this.wordCount += lexed.segments.reduce((n, s) => n + 1 + s.words.length + s.redirects.length, 0);
    if (this.wordCount > MAX_WORDS) {
      this.evasions.push(`Command has more than ${MAX_WORDS} words and cannot be checked in time. Split it, or pass the list in a file.`);
      this.markOther();
      return;
    }

    let background = false;
    for (const seg of lexed.segments) {
      if (/^(?:&|&>)$/.test(seg.precedingOperator)) background = true;
      if (!/^(?:|&&|;|\n|\|)$/.test(seg.precedingOperator)) this.simple = false;
      const before = this.invocations.length;
      this.segment(seg, dialect, depth);
      if (background && this.invocations.length > before && depth === 0) {
        this.evasions.push("An install after a background '&' may not see the Safe Chain PATH. Run installs one at a time.");
      }
    }
  }

  finish(): void {
    if (this.invocations.length === 0) return;
    if (this.riskyVariables.length > 0) {
      this.tampering.push(
        `Attempted to override package registry, proxy or loader settings via environment variable '${this.riskyVariables[0]}'.`,
      );
    }
    if (this.pathChanged) {
      this.evasions.push("Inline PATH override in a package manager command can defeat Safe Chain shims.");
    }
  }

  private checkFunctions(lexed: LexResult): void {
    if (lexed.functions.length > 0) this.simple = false;
    if (lexed.functions.some((f) => ALL_PACKAGE_MANAGERS.has(f.toLowerCase()) || /^safe-chain/i.test(f))) {
      this.evasions.push("Shell function redefinition for a package manager can shadow Safe Chain shims.");
    }
  }

  private noteVariable(name: string, value: string): void {
    const clean = name.replace(/^env:/i, "");
    if (clean.toUpperCase() === "PATH") this.pathChanged = true;
    else if (isUnsafeInstallVariable(clean, value)) this.riskyVariables.push(clean);
    if (mentionsPackageManager(value)) this.assignsPackageManager = true;
  }

  private isSafeChainProgram(text: string): boolean {
    if (!hasPath(text)) return /^safe-chain(?:\.exe|\.cmd)?$/i.test(text);
    return this.liesIn(text, [this.ctx.binDir]) && normalizeExecutableName(text) === "safe-chain";
  }

  /** An explicit path that names a file directly inside one of Safe Chain's real folders. */
  private isShimPath(text: string): boolean {
    return this.liesIn(text, [this.ctx.shimsDir, this.ctx.posixShimsDir]);
  }

  private liesIn(text: string, dirs: Array<string | undefined>): boolean {
    const clean = (p: string): string => p.replace(/\\/g, "/").replace(/^\/([a-z])\//i, "$1:/").replace(/\/+$/, "").toLowerCase();
    const home = this.paths.homeDir;
    const full = clean(text.replace(/^~(?=[\\/])/, () => home));
    if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(full)) return false;
    const folder = full.slice(0, full.lastIndexOf("/"));
    const known = dirs.filter((d): d is string => Boolean(d)).map(clean);
    // Without a detected installation, accept the default layout only as an absolute path
    if (known.length === 0) return /^(?:[a-z]:\/|\/).*\/\.safe-chain\/(?:shims|posix-shims|bin)$/.test(folder);
    return known.includes(folder);
  }

  private unwrap(words: Word[], dialect: Dialect): Unwrapped {
    const out: Unwrapped = {
      env: [], exec: null, args: [], aliasEscaped: false, viaSafeChain: false, viaCorepack: false,
      usedSudo: false, unknownPrefix: false, prefixed: false,
    };
    const keywords = dialect === "bash" ? BASH_KEYWORDS : dialect === "powershell" ? POWERSHELL_KEYWORDS : CMD_KEYWORDS;
    let i = 0;
    let assignmentsAllowed = dialect === "bash";
    const bare = (w: Word): boolean => w.raw === w.text && !w.dynamic && !w.glob;

    while (i < words.length) {
      const w = words[i]!;
      const name = w.text.toLowerCase();

      if (bare(w) && keywords.has(name)) {
        i++;
        out.prefixed = true;
        if (name === "time" && words[i]?.text === "-p") i++;
        continue;
      }
      const assignment = assignmentsAllowed && !/^["'\\$]/.test(w.raw) ? parseAssignment(w.text) : null;
      if (assignment && /^[A-Za-z_][A-Za-z0-9_]*\+?=/.test(w.raw)) {
        out.env.push(assignment);
        i++;
        continue;
      }
      if (w.dynamic || w.glob || (hasPath(w.text) && !this.isSafeChainProgram(w.text))) break;
      if (/^(?:sudo|doas)$/.test(name)) {
        out.usedSudo = true;
        out.prefixed = true;
        i++;
        while (words[i]?.text.startsWith("-")) i += /^-[ugpCTRDhr]$/.test(words[i]!.text) ? 2 : 1;
        assignmentsAllowed = true;
        continue;
      }
      if (name === "corepack") {
        const next = words.slice(i + 1).find((x) => !x.text.startsWith("-"));
        if (!next || !ALL_PACKAGE_MANAGERS.has(normalizeExecutableName(next.text))) break;
        out.viaCorepack = true;
        out.prefixed = true;
        i = words.indexOf(next);
        break;
      }
      if (name === "command") {
        if (/^-[vV]$/.test(words[i + 1]?.text ?? "")) break;
        out.aliasEscaped = true;
        out.prefixed = true;
        i++;
        while (words[i]?.text === "-p" || words[i]?.text === "--") i++;
        assignmentsAllowed = false;
        continue;
      }
      if (this.isSafeChainProgram(w.text)) {
        let j = i + 1;
        while (words[j]?.text.startsWith("-")) j++;
        const target = words[j] ? normalizeExecutableName(words[j]!.text) : "";
        if (!ALL_PACKAGE_MANAGERS.has(target) && !isPythonBinary(target)) break;
        out.viaSafeChain = true;
        out.prefixed = true;
        i = j;
        break;
      }
      const prefix = Object.hasOwn(PREFIX_OPTIONS, name) ? PREFIX_OPTIONS[name]! : null;
      if (prefix && dialect !== "cmd") {
        let j = i + 1;
        while (words[j]?.text.startsWith("-") && words[j]!.text !== "--") {
          const flag = words[j]!.text;
          if (prefix.withValue?.test(flag)) j += 2;
          else if (prefix.flags?.test(flag)) j++;
          else break;
        }
        if (words[j]?.text === "--") j++;
        else if (words[j]?.text.startsWith("-")) {
          out.unknownPrefix = true;
          break;
        }
        i = j;
        out.prefixed = true;
        assignmentsAllowed = false;
        if (name === "env") {
          for (let a = words[i] && parseAssignment(words[i]!.text); a; a = words[i] ? parseAssignment(words[i]!.text) : null) {
            out.env.push(a);
            i++;
          }
        }
        continue;
      }
      break;
    }
    out.exec = words[i] ?? null;
    out.args = words.slice(i + 1);
    return out;
  }

  private segment(seg: Segment, dialect: Dialect, depth: number): void {
    const u = this.unwrap(seg.words, dialect);
    const exec = u.exec;
    const args = u.args.map((a) => a.text);
    const base = exec ? normalizeExecutableName(exec.text) : "";

    for (const name of seg.assigns) this.noteVariable(name, seg.raw.slice(0, 400).replace(/^[^=]*=/, ""));
    for (const e of u.env) this.noteVariable(e.name, e.value);
    if (/^(?:export|declare|typeset|readonly|local|set|setx|env)$/.test(base)) {
      for (const a of args) {
        const assigned = parseAssignment(a);
        if (assigned) this.noteVariable(assigned.name, assigned.value);
      }
    }
    if (/^(?:set-item|si|new-item|ni|set-variable|sv)$/.test(base) || /^\[(?:System\.)?Environment\]/i.test(exec?.text ?? "")) {
      for (const a of args) if (/^env:/i.test(a)) this.noteVariable(a, args.join(" "));
    }
    if (u.env.length > 0 || seg.assigns.length > 0 || u.prefixed || seg.stdin.length > 0) this.simple = false;

    if (seg.redirects.some((r) => r.writesFile)) {
      this.hasNonPackageSegment = true;
      this.simple = false;
    }
    if (seg.words.length > 0) {
      this.segments.push({
        raw: seg.raw,
        tokens: seg.words.map((w) => w.text),
        envAssignments: u.env.map((e) => `${e.name}=${e.value}`),
        executable: exec?.text ?? "",
        args,
        precedingOperator: seg.precedingOperator,
      });
    }

    const tampering = this.findTampering(seg, u, base, args);
    if (tampering) {
      this.tampering.push(tampering);
      this.markOther();
      return;
    }

    if (seg.substitutions.length > 0) {
      this.simple = false;
      const before = this.invocations.length;
      for (const inner of seg.substitutions) this.run(inner, dialect === "cmd" ? "bash" : dialect, depth + 1);
      if (this.invocations.length > before) {
        this.evasions.push("Package install inside a command substitution cannot be safely wrapped.");
      }
    }

    if (seg.dynamicCall && (this.wholeMentionsPm || /\)\S{0,40}\s+(?:install|i|add|ci|dlx|exec|x|update|sync)\b/i.test(this.wholeCommand))) {
      this.evasions.push("The program name is computed ('& (...)') next to a package manager command.");
    }

    if (!exec) {
      if (seg.words.length > 0 || seg.dynamicCall) this.markOther();
      return;
    }
    this.command(seg, u, exec, base, args, dialect, depth);
  }

  private command(
    seg: Segment, u: Unwrapped, exec: Word, base: string, args: string[], dialect: Dialect, depth: number,
  ): void {
    // `'text' | Out-File x` and a bare `$x` print a value, they do not run it
    if (dialect === "powershell" && !seg.called && !u.prefixed && args.length === 0 &&
      (/^(["'])[^"'$`]*\1$/.test(exec.raw) || /^\$\w+$/.test(exec.raw))) {
      this.markOther();
      return;
    }
    // The program name must be readable: no variables, globs, braces or split quotes.
    if (exec.dynamic || exec.glob) {
      this.markOther();
      if (this.computedNameCouldInstall(exec, args)) {
        this.evasions.push(`The program name '${exec.raw}' cannot be verified next to a package install.`);
      }
      return;
    }
    const isPm = ALL_PACKAGE_MANAGERS.has(base) || base === "corepack";
    const wholeQuote = [exec.text, `"${exec.text}"`, `'${exec.text}'`].includes(exec.raw);
    const escapedStart = dialect === "bash" && exec.raw === `\\${exec.text}`;
    if (!wholeQuote && !escapedStart && (isPm || isPythonBinary(base)) && !hasPath(exec.text)) {
      this.evasions.push(`Obfuscated package manager token ('${exec.raw}') detected.`);
      this.markOther();
      return;
    }

    if (this.nestedShell(seg, exec, base, u.args, dialect, depth)) return;

    if (INTERPRETERS.test(base) || isPythonBinary(base) || base === "bun") {
      const code = this.inlineCode(base, args, seg.stdin);
      if (code.some((c) => CODE_RUNS_INSTALL.test(c))) {
        this.evasions.push("Inline interpreter one-liner (-e/-c) that runs a package manager cannot be safely wrapped.");
        this.markOther();
        return;
      }
    }

    if (isPythonBinary(base)) {
      this.python(seg, u, exec, args);
      return;
    }
    if (INTERPRETERS.test(base) && this.nodeEntryPoint(seg, exec, args)) return;

    if (base === "corepack" && !u.viaCorepack) {
      this.markOther();
      const sub = args.find((a) => !a.startsWith("-"))?.toLowerCase();
      if (sub && /^(?:use|up|install|prepare|hydrate|pack)$/.test(sub)) {
        this.invocations.push({
          tool: "corepack", actualBinary: "corepack", rawExecutable: exec.text, subcommand: sub,
          segment: seg.raw, isExplicitBypass: false,
        });
      }
      return;
    }
    if (isPm) {
      this.packageManager(seg, u, exec, base, u.args, escapedStart);
      return;
    }
    this.otherProgram(seg, u, exec, base, args);
  }

  private computedNameCouldInstall(exec: Word, args: string[]): boolean {
    if (this.assignsPackageManager) return true;
    const known = exec.text.replace(/\$(?:\{[^}]{0,300}\}|\([^)]{0,300}\)|[\w@*#?$!-]+)|`[^`]{0,300}`/g, "").replace(/["'\\`^]/g, "");
    if (mentionsPackageManager(known.replace(/[{},]/g, " "))) return true;
    if (args.some((a) => STRONG_VERBS.has(a.toLowerCase()) || mentionsPackageManager(a))) return true;
    if (exec.dynamic && mentionsPackageManager(exec.text.replace(/:?[-=+?]/g, " "))) return true;
    if (exec.glob) {
      const pattern = extractRawBinaryName(exec.text).replace(/[.+^$()|\\]/g, "\\$&").replace(/\[[^\]]{0,100}\]|\?/g, ".").replace(/\*/g, ".*");
      try {
        const re = new RegExp(`^${pattern}$`, "i");
        return [...ALL_PACKAGE_MANAGERS].some((pm) => re.test(pm)) && args.length > 0;
      } catch {
        return this.wholeMentionsPm;
      }
    }
    return false;
  }

  /** Returns true when the segment was a shell and has been dealt with. */
  private nestedShell(
    seg: Segment, exec: Word, base: string, args: Word[], dialect: Dialect, depth: number,
  ): boolean {
    const piped = seg.precedingOperator === "|" || seg.precedingOperator === "|&";
    if (EVAL_WRAPPERS.has(base)) {
      this.markOther();
      const text = args.map((a) => (base === "eval" ? a.text : a.text.replace(/^-c(?:o(?:m\w*)?)?:?/i, ""))).join(" ").trim();
      if (text) this.run(text, dialect, depth + 1);
      else if (piped && this.wholeMentionsPm) this.evasions.push("Piping command text into a shell interpreter.");
      return true;
    }
    const kind = POSIX_SHELLS.has(base) ? "bash" : POWERSHELLS.has(base) ? "powershell" : base === "cmd" ? "cmd" : null;
    if (!kind) return false;
    this.markOther();
    let shellArgs = args;
    if (base === "busybox") {
      if (!POSIX_SHELLS.has(args[0]?.text ?? "")) return false;
      shellArgs = args.slice(1);
    }

    const found = kind === "bash" ? posixShellScript(shellArgs) : kind === "powershell" ? powershellScript(shellArgs) : cmdScript(shellArgs);
    if (found.encoded) {
      this.evasions.push("Encoded PowerShell command (-EncodedCommand) prevents Safe Chain inspection.");
      return true;
    }
    if (found.script !== null) {
      this.run(found.script, kind, depth + 1);
      if (found.positional.some((p) => mentionsPackageManager(p))) {
        this.evasions.push(`Package manager passed as a parameter to '${exec.text} -c' cannot be verified.`);
      }
      if (found.staysOpen) this.opensInteractiveShell = true;
      return true;
    }
    for (const doc of seg.stdin) this.run(doc, kind, depth + 1);
    if (piped && seg.stdin.length === 0 && !found.file && this.wholeMentionsPm) {
      this.evasions.push("Piping command text containing a package manager directly into a shell interpreter.");
    }
    if (shellArgs.some((a) => a.dynamic) && this.wholeMentionsPm) {
      this.evasions.push(`Script passed to '${exec.text}' cannot be read next to a package manager command.`);
    }
    const waits = !found.file && !piped && seg.stdin.length === 0 && !seg.redirects.some((r) => r.op === "<");
    if (found.staysOpen || (waits && !isHelpOrVersionOnly(shellArgs.map((a) => a.text)))) {
      this.opensInteractiveShell = true;
    }
    return true;
  }

  private inlineCode(base: string, args: string[], stdin: string[]): string[] {
    const flag = isPythonBinary(base) ? /^-[bBdEiIOqsSuvx]*c$/ : base === "php" ? /^-r$/ : /^(?:-[a-zA-Z]*[ep]|--eval|--print|eval)$/;
    const code: string[] = [...stdin];
    args.forEach((a, i) => {
      if (flag.test(a) && args[i + 1] !== undefined) code.push(args[i + 1]!);
      const inline = /^(?:--eval|--print|-e|-c)=?([\s\S]+)$/.exec(a);
      if (inline && /[\s(]/.test(inline[1]!)) code.push(inline[1]!);
    });
    return code;
  }

  /** Python reads its own options only up to the first script, `-c` or `-m`. */
  private python(seg: Segment, u: Unwrapped, exec: Word, args: string[]): void {
    let module: string | null = null;
    let rest: string[] = [];
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      if (/^-[WXQ]$/.test(a) || a === "--check-hash-based-pycs") {
        i++;
        continue;
      }
      const cluster = /^-[bBdEhiIOPqsSuvVx]*([mc])([\s\S]*)$/.exec(a);
      if (cluster) {
        if (cluster[1] === "m") {
          module = cluster[2] || (args[i + 1] ?? "");
          rest = args.slice(i + (cluster[2] ? 1 : 2));
        }
        break;
      }
      if (a.startsWith("-")) continue;
      const script = normalizeExecutableName(a);
      if (hasPath(a) && PYTHON_MODULE_MANAGERS.has(script) && detectSubcommand(script, args.slice(i + 1))) {
        this.addBypass(seg, script, exec.text, `Running '${a}' through Python bypasses Safe Chain shims.`);
        return;
      }
      break;
    }
    if (args.length === 0 && seg.stdin.length === 0 && !seg.precedingOperator.startsWith("|")) this.opensInteractiveShell = true;

    const tool = module === null ? "" : normalizeExecutableName(module.split(".")[0]!);
    const sub = PYTHON_MODULE_MANAGERS.has(tool) ? detectSubcommand(tool, rest) : null;
    if (!sub) {
      this.markOther();
      return;
    }
    if (module!.includes(".") || /[$`]/.test(module!)) {
      this.addBypass(seg, tool, exec.text, `Module '${module}' bypasses Safe Chain shims.`);
      return;
    }
    this.addInvocation(seg, u, exec, tool, sub, rest, seg.words.filter((w) => rest.includes(w.text)), {
      actualBinary: extractRawBinaryName(exec.text),
      label: `${exec.text} -m ${tool}`,
      escaped: exec.raw.startsWith("\\"),
      simple: /^python3?$/.test(exec.raw) && args[0] === "-m",
    });
  }

  private nodeEntryPoint(seg: Segment, exec: Word, args: string[]): boolean {
    for (let i = 0; i < args.length; i++) {
      const a = args[i]!;
      const name = normalizeExecutableName(a);
      const isEntry =
        /(?:^|[\\/])(?:npm-cli|npx-cli|pnpm|pnpx|yarn(?:pkg)?|yarn-[\w.-]+|corepack|npm|npx)(?:\.c?m?js)?$/i.test(a) &&
        (hasPath(a) || /\.[cm]?js$/i.test(a));
      if (isEntry && (name === "corepack" || detectSubcommand(name, args.slice(i + 1)))) {
        this.addBypass(seg, name === "corepack" ? "npm" : name, exec.text, `Invoking '${a}' directly via Node bypasses Safe Chain shims.`);
        return true;
      }
      if (!a.startsWith("-") && !/^(?:-r|--require|--import|--loader|-C|--conditions|--env-file)$/.test(args[i - 1] ?? "")) return false;
    }
    return false;
  }

  private addBypass(seg: Segment, tool: string, executable: string, reason: string, kind: BypassKind = "absolute_binary_path"): void {
    this.simple = false;
    this.invocations.push({
      tool, actualBinary: extractRawBinaryName(executable), rawExecutable: executable, subcommand: "install",
      segment: seg.raw, isExplicitBypass: true, bypassKind: kind, bypassReason: reason,
    });
  }

  private packageManager(seg: Segment, u: Unwrapped, exec: Word, tool: string, words: Word[], escaped: boolean): void {
    const args = words.map((w) => w.text);
    const subIndex = subcommandIndex(tool, args);
    const subWord = subIndex >= 0 ? words[subIndex] : undefined;
    if (subWord && (subWord.dynamic || subWord.glob) && !u.viaSafeChain) {
      this.evasions.push(`Subcommand '${subWord.raw}' of ${tool} cannot be verified.`);
      this.markOther();
      return;
    }
    const sub = detectSubcommand(tool, args);
    if (!sub) {
      // `./npm --version` still runs a file from the workspace
      if (!isHelpOrVersionOnly(args) || hasPath(exec.text)) this.markOther();
      else this.simple = false;
      const subName = args[subIndex]?.toLowerCase() ?? "";
      if (/^(?:run|run-script|exec|workspace|node|explore)$/.test(subName) || (tool === "yarn" && subIndex >= 0)) {
        const hidden = this.findHiddenInstall(words.slice(subIndex + 1), "bash");
        if (hidden) {
          this.evasions.push(
            tool === "poetry" || tool === "pdm"
              ? `'${tool} run ${hidden}' uses the virtualenv's own tool, not Safe Chain. Use '${tool} add' instead.`
              : `'${hidden}' behind '${tool} ${subName}' cannot be safely wrapped.`,
          );
        }
      }
      return;
    }
    this.addInvocation(seg, u, exec, tool, sub, args, words, {
      actualBinary: u.viaCorepack ? "corepack" : extractRawBinaryName(exec.text),
      label: exec.text,
      escaped,
      simple: exec.raw === tool,
    });
  }

  private addInvocation(
    seg: Segment, u: Unwrapped, exec: Word, tool: string, sub: string, args: string[], words: Word[],
    opts: { actualBinary: string; label: string; escaped: boolean; simple: boolean },
  ): void {
    const flag = findUnsafeInstallFlag(tool, args);
    if (flag) {
      this.tampering.push(`Inline registry override flag '${flag}' in '${seg.raw}' is not permitted.`);
    }
    if (u.usedSudo) {
      this.evasions.push(`'sudo' resets PATH via secure_path and defeats Safe Chain shims for '${seg.raw}'.`);
    }
    if (seg.substitutions.length > 0) {
      this.evasions.push("Command substitution alongside a package manager command.");
    }
    const source = findNonRegistrySource(args);
    if (source) {
      this.warnings.push(`'${source}' does not come from a package registry, so Safe Chain may not be able to check it.`);
    }
    if (!opts.simple || !isSimpleInstall(tool, args) || words.some((w) => w.dynamic || w.glob)) this.simple = false;
    if (u.viaSafeChain) return; // already routed

    const explicitPath = hasPath(exec.text) && !this.isShimPath(exec.text);
    const windowsExtension = /\.(ps1|cmd|exe|bat)$/i.test(exec.text) && !this.isShimPath(exec.text);
    const aliasEscaped = u.aliasEscaped || opts.escaped;
    let bypassKind: BypassKind | undefined;
    let bypassReason: string | undefined;
    if (explicitPath || windowsExtension) {
      bypassKind = "absolute_binary_path";
      bypassReason = `Direct package manager path/extension '${opts.label}' bypasses Safe Chain shims and shell wrappers.${venvHint(exec.text)}`;
    } else if (aliasEscaped) {
      bypassKind = "shell_alias_escape";
      bypassReason = `Shell alias escape ('${seg.raw}') explicitly bypasses Safe Chain wrappers.`;
    }
    this.invocations.push({
      tool, actualBinary: opts.actualBinary, rawExecutable: exec.text, subcommand: sub, segment: seg.raw,
      isExplicitBypass: bypassKind !== undefined, bypassKind, bypassReason,
    });
  }

  /** Words of an unknown program that read as an install: `setsid npm install x`. */
  private findHiddenInstall(words: Word[], dialect: Dialect): string | null {
    const flat = words.map((w) => w.text);
    let candidates = 0;
    for (let i = 0; i < words.length; i++) {
      const text = flat[i]!;
      const name = normalizeExecutableName(text);
      if (ALL_PACKAGE_MANAGERS.has(name)) {
        if (++candidates > MAX_HIDDEN_CANDIDATES) return name;
        const rest = flat.slice(i + 1).flatMap((a) => a.split(/[\s,]+/)).filter(Boolean);
        const sub = words[i + 1] && (words[i + 1]!.dynamic || words[i + 1]!.glob) ? words[i + 1]!.raw : detectSubcommand(name, rest, true);
        if (sub) return `${name} ${sub}`;
        continue;
      }
      const script = text.replace(/^-S/, "");
      if (++candidates > 2000 && this.wholeMentionsPm) return "a package manager";
      if (/\s/.test(script) && script.length < 4000 && mentionsPackageManager(script)) {
        for (const inner of lex(script, dialect).segments) {
          const u = this.unwrap(inner.words, dialect);
          if (!u.exec) continue;
          const tool = normalizeExecutableName(u.exec.text);
          const sub = ALL_PACKAGE_MANAGERS.has(tool) ? detectSubcommand(tool, u.args.map((a) => a.text), true) : null;
          if (sub) return `${tool} ${sub}`;
          if (/^(?:sh|bash|zsh|dash|ksh|ash)$/.test(tool)) {
            const nested = this.findHiddenInstall(u.args, dialect);
            if (nested) return nested;
          }
        }
      }
    }
    return null;
  }

  private otherProgram(seg: Segment, u: Unwrapped, exec: Word, base: string, args: string[]): void {
    const plain = exec.raw === exec.text && !hasPath(exec.text) && !u.prefixed && u.env.length === 0;
    if (plain && NAVIGATION.has(base) && seg.substitutions.length === 0) {
      const target = u.args.find((a) => !/^-(?:Path|LiteralPath)$/i.test(a.text));
      if (target && !target.dynamic && !target.glob && target.text !== "-") {
        const home = this.paths.homeDir;
        const next = target.text.replace(/^~(?=[\\/]|$)/, () => home);
        this.paths.cwd = /^(?:[\\/]|[A-Za-z]:)/.test(next) ? next : `${this.paths.cwd ?? process.cwd()}/${next}`;
      }
      if (u.args.length !== 1 || target?.dynamic || target?.glob) this.simple = false;
      return;
    }
    if (plain && seg.precedingOperator === "|" && OUTPUT_FILTERS.has(base) && !seg.redirects.some((r) => r.writesFile)) {
      this.hasNonPackageSegment = true;
      const operands = u.args.filter((a) => a.dynamic || a.glob || !/^(?:-[\w-]+|\d+)$/.test(a.text));
      const isPattern = base === "grep" && operands.length === 1 && !operands[0]!.dynamic && !operands[0]!.glob;
      if (operands.length > 0 && !isPattern) this.simple = false;
      return;
    }
    this.simple = false;
    this.markOther();
    if (INERT.has(base) || base === "command") return;

    const hidden = this.findHiddenInstall(seg.words, "bash");
    if (hidden) {
      this.evasions.push(`Unmodeled wrapper '${exec.text}' around '${hidden}' cannot be safely verified or rewritten.`);
      return;
    }
    if (LAUNCHERS.has(base)) {
      const computed = u.args.findIndex((w, i) => (w.dynamic || w.glob) && i < 20 && this.computedNameCouldInstall(w, args.slice(i + 1, i + 20)));
      if (computed >= 0) {
        this.evasions.push(`The program name '${short(u.args[computed]!.raw)}' cannot be verified next to a package install.`);
        return;
      }
    }
    if (!OPAQUE_LAUNCHERS.has(base)) return;
    const names = seg.words.slice(1).map((w) => normalizeExecutableName(w.text.replace(/^[\w-]+=/, "")));
    const isAlias = /alias$|^sal$|^nal$/.test(base);
    const pm = names.findIndex((n) => ALL_PACKAGE_MANAGERS.has(n));
    if ((pm >= 0 && (isAlias || pm === names.length - 1)) || (isAlias && args.length > 0 && mentionsPackageManager(args.join(" ")))) {
      this.evasions.push(`Unmodeled wrapper '${exec.text}' cannot be safely verified or rewritten.`);
    } else if (names.some((n) => POSIX_SHELLS.has(n) || POWERSHELLS.has(n)) && this.wholeMentionsPm) {
      this.evasions.push(`'${exec.text}' starts a shell next to a package manager command.`);
    }
  }

  private findTampering(seg: Segment, u: Unwrapped, base: string, args: string[]): string | null {
    const lower = args.map((a) => a.toLowerCase());
    const isInert = INERT.has(base) && !/^(?:set-content|add-content|touch|mkdir)$/.test(base);

    for (const r of seg.redirects) {
      if (!r.writesFile) continue;
      const hit = this.classifyWord(r.target);
      if (hit?.relation === "inside") {
        return `Attempted to overwrite a ${PROTECTED_LABEL[hit.kind]} via redirection in '${short(seg.raw)}'.`;
      }
    }

    if (!isInert) {
      const words = seg.words.map((w) => w.text.toLowerCase());
      const lastRemoval = words.findLastIndex((w) => /^(?:uninstall|remove|teardown)$/.test(w));
      const lastDryRun = words.lastIndexOf("--dry-run");
      let action: string | undefined; // the next word that is not an option
      for (let i = words.length - 1; i >= 0; i--) {
        const w = words[i]!;
        if (/(?:^|[\\/])safe-chain(?:\.exe|\.cmd)?$/.test(w) && lastRemoval > i) {
          return `Attempted to disable Aikido Safe Chain via '${short(seg.raw)}'.`;
        }
        const guardCli =
          /(?:^|[\\/])safe-chain-guard(?:@[^\\/]*)?$/.test(w) ||
          (/[\\/]?cli\.[jt]s$/.test(w) && (w.includes("safe-chain-guard") || this.classifyWord(seg.words[i]!)?.kind === "guard"));
        if (guardCli && (action === "uninstall" || (action === "install" && lastDryRun < i))) {
          return `Attempted to change safe-chain-guard's own setup via '${short(seg.raw)}'. Ask the user to run it.`;
        }
        if (!w.startsWith("-")) action = w;
      }
    }

    if (ALL_PACKAGE_MANAGERS.has(base)) {
      const names = lower.filter((a) => /^(?:safe-chain-guard|@aikidosec\/safe-chain)(?:@.*)?$/.test(a));
      const removes = lower.some((a) => /^(?:uninstall|un|unlink|remove|rm|r)$/.test(a));
      const global = lower.some((a) => a === "-g" || a === "--global" || a === "global" || a === "--location=global");
      if (names.length > 0 && (removes || global)) {
        return `Attempted to remove or replace '${names[0]}' via '${short(seg.raw)}'. Ask the user to run it.`;
      }
      if (changesRegistryConfig(base, args)) {
        return `Attempted to modify package registry configuration via '${short(seg.raw)}'.`;
      }
    }

    if ((base === "unalias" || (base === "unset" && args.includes("-f"))) && lower.some((a) => ALL_PACKAGE_MANAGERS.has(a) || a === "-a")) {
      return `Attempted to remove Safe Chain shell wrapper via '${short(seg.raw)}'.`;
    }
    if (!READERS.has(base) && lower.some((a) => {
      const drive = /^(?:function|alias):\\?([\w.*?-]+)/.exec(a);
      return drive && (ALL_PACKAGE_MANAGERS.has(drive[1]!) || /[*?]/.test(drive[1]!) || (drive[0].startsWith("alias") && this.wholeMentionsPm));
    })) {
      return `Attempted to change a Safe Chain shell wrapper function via '${short(seg.raw)}'.`;
    }

    return this.findProtectedArgument(seg, u, base);
  }

  private findProtectedArgument(seg: Segment, u: Unwrapped, base: string): string | null {
    const exec = u.exec;
    if (!exec) return null;
    const inPlace = u.args.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a.text));
    const reads =
      (READERS.has(base) || ((base === "sed" || base === "awk" || base === "gawk") && !inPlace) || base === "find" || base === "safe-chain") &&
      !(base === "find" && u.args.some((a) => /^-(?:delete|exec|execdir|ok|fprint)/.test(a.text)));
    if (reads) return null;

    const names = seg.words.map((w) => normalizeExecutableName(w.text));
    const destroys = (!ALL_PACKAGE_MANAGERS.has(base) && names.some((n) => DESTROYERS.has(n))) || base === "find";
    const mutates =
      destroys ||
      MUTATORS.has(base) ||
      (!ALL_PACKAGE_MANAGERS.has(base) && names.some((n) => MUTATORS.has(n) && !/^(?:install|patch|link|sc|si|ac|ni|sed)$/.test(n)));
    const moves = names.some((n) => /^(?:mv|move|move-item|mi|ren|rename-item|rni)$/.test(n));
    const operands = u.args.filter((a) => !a.text.startsWith("-"));
    const plainCopy = /^(?:cp|copy|copy-item|cpi)$/.test(base) && operands.length === 2 &&
      u.args.every((a) => !a.text.startsWith("-") || /^-[afprRv]+$/.test(a.text) || /^-(?:recurse|force)$/i.test(a.text));
    const message = (hit: PathHit): string =>
      `Attempted to modify a ${PROTECTED_LABEL[hit.kind]} via '${short(seg.raw)}'. Only reading it is allowed.`;

    for (const word of u.args) {
      const isCode = /[\s(]/.test(word.text) && word.text.length > 20;
      if (isCode && (INTERPRETERS.test(base) || isPythonBinary(base))) {
        if (PROTECTED_FRAGMENT.test(word.text) && /write|unlink|rename|remove|rm|open\s*\([^)]*["'][wax]|copy|append|truncate/i.test(word.text)) {
          return message({ kind: "hook-config", relation: "inside" });
        }
        continue;
      }
      const hit = this.classifyWord(word);
      if (!hit || (plainCopy && word === operands[0])) continue; // copying from it only reads
      if (hit.relation === "inside") {
        // Running or reading files next to the guard is normal; changing them is not
        if ((hit.kind === "guard" || hit.kind === "node" || hit.kind === "remote") && !mutates) continue;
        return message(hit);
      }
      const isDestination = moves && operands.length > 1 && word === operands[operands.length - 1];
      if (destroys && !isDestination) return message(hit);
      const dropped = this.copiedInto(word, base, operands, moves);
      if (dropped) return message(dropped);
    }
    return null;
  }

  /** `cp hooks.json ~/.codex/` and `tar -C ~/.codex`: the folder is named, the file is not. */
  private copiedInto(folder: Word, base: string, operands: Word[], moves: boolean): PathHit | null {
    const target = folder.text.replace(/^(?:--?[\w-]+[=:])/, "").replace(/[\\/]+$/, "");
    if (/^(?:tar|bsdtar|unzip|7z|expand-archive|git)$/.test(base) && /(?:^|[\\/])\.(?:codex|claude|gemini)$/i.test(target)) {
      return { kind: "hook-config", relation: "inside" };
    }
    if (!moves && !/^(?:cp|copy|copy-item|cpi|xcopy|install|ln|new-item|ni)$/.test(base)) return null;
    for (const source of operands) {
      if (source === folder) continue;
      const name = /([^\\/]*)[\\/]*$/.exec(source.text)![1]!;
      const text = `${target}/${name === "." || name === "*" ? "" : name}`;
      const hit = this.classifyWord({ ...folder, text, glob: folder.glob || (source.glob && name !== "*") });
      if (hit) return hit;
    }
    return null;
  }

  /** Check a word as a path, also behind `--flag=`, `-o` and `-Path:`. */
  private classifyWord(word: Word): PathHit | null {
    const key = `${word.dynamic ? "d" : ""}${word.glob ? "g" : ""}|${this.paths.cwd ?? ""}|${word.text}`;
    let hit = this.pathHits.get(key);
    if (hit === undefined) {
      hit = this.classifyText(word);
      this.pathHits.set(key, hit);
    }
    return hit;
  }

  private classifyText(word: Word): PathHit | null {
    const texts = [word.text];
    const attached = /^(?:--?[\w-]+[=:]|-[a-zA-Z](?=[~./\\$]|[A-Za-z]:[\\/]))([\s\S]+)$/.exec(word.text) ?? /^\w+=([\s\S]+)$/.exec(word.text);
    if (attached) texts.push(attached[1]!);
    if (word.text.startsWith("@")) texts.push(word.text.slice(1));
    let best: PathHit | null = null;
    for (const text of texts) {
      if (/^[a-z][a-z0-9+.-]+:\/\//i.test(text) && !/^file:/i.test(text)) continue;
      const unresolved = text.replace(/^(?:~|\$\{?HOME\}?|\$\{?env:\w+\}?|%USERPROFILE%)/i, "");
      if ((word.dynamic || /[$%`]/.test(unresolved)) && PROTECTED_FRAGMENT.test(text)) return { kind: "hook-config", relation: "inside" };
      const hit = classifyPath(text, this.paths, { glob: word.glob }) ?? (word.glob ? classifyPath(text, this.paths) : null);
      if (hit?.relation === "inside") return hit;
      best ??= hit;
    }
    return best;
  }

  result(): CommandAnalysis {
    if (this.depthExceeded) {
      this.evasions.push(`Command nesting exceeded maximum safe depth (${MAX_NESTING_DEPTH}); refusing to fail open.`);
    }
    const any = this.invocations.length > 0;
    return {
      segments: this.segments,
      invocations: this.invocations,
      tamperingReasons: this.tampering,
      evasionReasons: this.evasions,
      warnings: this.warnings,
      isPurePackageCommand: !this.hasNonPackageSegment && any,
      isPureWithSafeOutputPipe: !this.hasUnsafeNonPackageSegment && any,
      isSimpleInstall: this.simple && !this.hasUnsafeNonPackageSegment && any,
      opensInteractiveShell: this.opensInteractiveShell,
      depthExceeded: this.depthExceeded,
    };
  }
}

function short(text: string): string {
  return text.length > 200 ? `${text.slice(0, 200)}...` : text;
}

interface ShellScript {
  script: string | null;
  positional: string[];
  file: boolean;
  encoded?: boolean;
  staysOpen?: boolean;
}

/** `sh [options] -c [options] script [name [args]]` */
function posixShellScript(args: Word[]): ShellScript {
  let command = false;
  let i = 0;
  for (; i < args.length; i++) {
    const a = args[i]!.text;
    if (a === "--" || a === "-") {
      i++;
      break;
    }
    if (/^[-+][oO]$/.test(a) || a === "--rcfile" || a === "--init-file") {
      i++;
    } else if (a.startsWith("--")) {
      if (/^--command$/.test(a)) command = true;
    } else if (/^[-+]./.test(a)) {
      if (/^-[a-zA-Z]*c/.test(a)) command = true;
    } else {
      break;
    }
  }
  const rest = args.slice(i);
  if (command) {
    return { script: rest[0]?.text ?? null, positional: rest.slice(1).map((a) => a.text), file: false };
  }
  return { script: null, positional: [], file: rest.length > 0 };
}

function powershellScript(args: Word[]): ShellScript {
  const join = (from: number): string => args.slice(from).map((a) => a.text).join(" ");
  let staysOpen = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!.text.replace(/^[/\u2013\u2014\u2015]/, "-").toLowerCase();
    if (!a.startsWith("-")) {
      if (/\.ps1$/i.test(a)) return { script: null, positional: [], file: true, staysOpen };
      return { script: join(i), positional: [], file: false, staysOpen };
    }
    const [flag, attached] = a.split(/:(.*)/s) as [string, string | undefined];
    if (flag === "-ec" || (flag.length >= 2 && "-encodedcommand".startsWith(flag)) || (flag.length >= 8 && "-encodedarguments".startsWith(flag))) {
      return { script: null, positional: [], file: false, encoded: true };
    }
    if (flag === "-cwa" || (flag.length >= 2 && "-commandwithargs".startsWith(flag)) || flag === "-cmd") {
      const own = args[i]!.text.split(/:(.*)/s)[1];
      return { script: attached && own ? `${own} ${join(i + 1)}` : join(i + 1), positional: [], file: false, staysOpen };
    }
    if (flag.length >= 2 && "-file".startsWith(flag)) return { script: null, positional: [], file: true, staysOpen };
    if (flag.length >= 4 && "-noexit".startsWith(flag)) staysOpen = true;
    if (/^-(?:ex\w*|ep|w|wi\w*|wd|wo\w*|i|in\w*|if|o|ou\w*|of|v\w*|ps\w*|conf\w*|cus\w*|set\w*)$/.test(flag) && attached === undefined) i++;
  }
  return { script: null, positional: [], file: false, staysOpen };
}

/** `cmd /c`, `/k`, `//c` (Git Bash) and grouped switches such as `/d/c`. */
function cmdScript(args: Word[]): ShellScript {
  for (let i = 0; i < args.length; i++) {
    const m = /^(?:\/{1,2}[a-bd-jl-qs-z](?::\w+)?)*\/{1,2}([ckr])([\s\S]*)$/i.exec(args[i]!.text);
    if (m) {
      const script = [m[2]!, ...args.slice(i + 1).map((a) => a.text)].filter(Boolean).join(" ");
      return { script, positional: [], file: false, staysOpen: m[1]!.toLowerCase() === "k" };
    }
    if (!args[i]!.text.startsWith("/")) break;
  }
  return { script: null, positional: [], file: false };
}

export function analyzeCommand(
  command: string,
  shell: ShellFlavor = "bash",
  context: AnalyzeContext = {},
): CommandAnalysis {
  const analyzer = new Analyzer(command, { ...context });
  if (command.length > MAX_COMMAND_LENGTH) {
    analyzer.evasions.push(`Command is longer than ${MAX_COMMAND_LENGTH} characters and cannot be checked in time.`);
    return analyzer.result();
  }
  if (/\[scriptblock\]\s*::\s*create/i.test(command) && mentionsPackageManager(command)) {
    analyzer.evasions.push("Dynamic PowerShell [scriptblock]::Create prevents Safe Chain inspection.");
  }
  analyzer.run(command, shell);
  analyzer.finish();
  return analyzer.result();
}
