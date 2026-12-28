/** Reads a command segment by segment, and the scripts inside it, and collects what it finds. */
import { type Dialect, type LexResult, lex, type Segment } from "../lexer.ts";
import { defaultPathContext, type PathContext } from "../protected.ts";
import { ALL_PACKAGE_MANAGERS, isHelpOrVersionOnly } from "../tools.ts";
import type { CommandAnalysis } from "../types.ts";
import type { CommandFacts } from "./command-facts.ts";
import { couldBeManager } from "./computed-names.ts";
import { Findings } from "./findings.ts";
import { findFolderChange } from "./folder-changes.ts";
import { findUnverifiedWrapper } from "./hidden-installs.ts";
import { findNodeEntryPoint, runsInstallFromCode } from "./interpreters.ts";
import { isComputed, isPythonBinary, mentionsPackageManager } from "./names.ts";
import { addEntryPoint, readCorepack, readPackageManager, readPython } from "./package-managers.ts";
import {
  isDisguisedManager,
  isPrintedValue,
  isUnprefixed,
  type ProgramCall,
  readCall,
  readsPipe,
  type StartedCall,
  startsProgram,
} from "./program-call.ts";
import { EVALUATORS, INTERPRETERS, NAVIGATION, OUTPUT_FILTERS } from "./programs.ts";
import { ProtectedPaths } from "./protected-paths.ts";
import { findShell, type NestedShell, readShellScript } from "./shells.ts";
import { findTampering } from "./tampering.ts";
import { Variables } from "./variables.ts";
import { TooMuchWork, WorkBudget } from "./work-budget.ts";
import { findParentheses } from "./working-folders.ts";
import { findWrappedScripts } from "./wrapped-scripts.ts";

const MAX_NESTING_DEPTH = 3;
/** Programs, options and arguments in one command line, heredoc text not counted. */
const MAX_WORDS = 15_000;

/** Where the command would run. Everything has a default. */
export interface AnalyzeContext extends Partial<PathContext> {
  shimsDir?: string;
  binDir?: string;
  posixShimsDir?: string;
}

/** Operators that run one program after the other, with nothing in between. */
const PLAIN_OPERATORS: readonly string[] = ["", "&&", ";", "\n", "|"];
const VERB_AFTER_CALL = /\)[^\s)]*\s+(?:install|i|add|ci|dlx|exec|x|update|sync)\b/i;
const CODE_INSTALLS =
  "Inline interpreter one-liner (-e/-c) that runs a package manager cannot be safely wrapped.";

export class Analyzer {
  private readonly command: string;
  private readonly findings = new Findings();
  private readonly paths: ProtectedPaths;
  private readonly facts: CommandFacts;
  /** The command has `(...) install`, as in `& ('n' + 'pm') install x`, or names a package manager. */
  private readonly maySplitManagerName: boolean;
  private wordCount = 0;

  constructor(command: string, context: AnalyzeContext) {
    const { platform, homeDir, cwd, safeChainRoot, guardRootDir, nodeExecPath } = context;
    const pathContext = defaultPathContext({
      ...(platform && { platform }),
      ...(homeDir && { homeDir }),
      cwd,
      safeChainRoot,
      guardRootDir,
      nodeExecPath,
    });
    const budget = new WorkBudget();
    this.command = command;
    this.facts = {
      folders: { ...context, homeDir: pathContext.homeDir },
      mentionsManager: mentionsPackageManager(command),
      variables: new Variables(budget),
      budget,
    };
    this.paths = new ProtectedPaths(pathContext, this.facts.variables, budget);
    this.maySplitManagerName = this.facts.mentionsManager || VERB_AFTER_CALL.test(command);
  }

  analyze(dialect: Dialect): CommandAnalysis {
    const { invocations } = this.findings;
    if (this.facts.mentionsManager && /\[scriptblock\]\s*::\s*create/i.test(this.command)) {
      this.findings.refuse("Dynamic PowerShell [scriptblock]::Create prevents Safe Chain inspection.");
    }
    try {
      this.readScript(this.command, dialect, 0);
    } catch (error) {
      // A RangeError means that the parts of the command are nested too deep for the lexer
      if (!(error instanceof TooMuchWork || error instanceof RangeError)) throw error;
      this.findings.refuse(
        "Command is too complex and cannot be checked in time. Split it into smaller ones.",
      );
    }
    if (invocations.length > 0) this.checkVariables();
    if (this.findings.depthExceeded) {
      this.findings.refuse(
        `Command nesting exceeded maximum safe depth (${MAX_NESTING_DEPTH}); refusing to fail open.`,
      );
    }
    return this.findings.toAnalysis();
  }

  /** Variables set anywhere in the command count, also after the install. */
  private checkVariables(): void {
    const { firstUnsafe, changesPath } = this.facts.variables;
    if (firstUnsafe !== null) {
      const settings = "package registry, proxy or loader settings";
      this.findings.tampering.push(
        `Attempted to override ${settings} via environment variable '${firstUnsafe}'.`,
      );
    }
    if (changesPath) {
      this.findings.refuse("Inline PATH override in a package manager command can defeat Safe Chain shims.");
    }
  }

  /** The whole command, or a script inside it: `depth` says how many shells it is in. */
  private readScript(script: string, dialect: Dialect, depth: number): void {
    const { invocations } = this.findings;
    if (depth > MAX_NESTING_DEPTH) {
      this.findings.depthExceeded = true;
      this.findings.noteOtherProgram();
      return;
    }
    this.facts.budget.spendOnReading(script);
    const lexed = lex(script, dialect);
    this.checkText(lexed);
    for (const { words, redirects } of lexed.segments) this.wordCount += 1 + words.length + redirects.length;
    if (this.wordCount > MAX_WORDS) {
      const reason = `Command has more than ${MAX_WORDS} words and cannot be checked in time.`;
      this.findings.refuse(`${reason} Split it, or pass the list in a file.`);
      return;
    }

    const parentheses = findParentheses(script, dialect, lexed.segments);
    let previous: StartedCall | null = null;
    let afterBackground = false;
    for (const [index, segment] of lexed.segments.entries()) {
      const { precedingOperator } = segment;
      this.paths.folders.startSegment(precedingOperator, parentheses?.[index]);
      if (precedingOperator === "&" || precedingOperator === "&>") afterBackground = true;
      if (!PLAIN_OPERATORS.includes(precedingOperator)) this.findings.noteNotPlain();
      const installsBefore = invocations.length;
      const call = readCall(segment, dialect, this.facts.folders);
      this.readSegment(call, previous, depth);
      this.followFolder(call, parentheses !== null);
      previous = startsProgram(call) ? call : null;
      if (depth === 0 && afterBackground && invocations.length > installsBefore) {
        this.findings.refuse(
          "An install after a background '&' may not see the Safe Chain PATH. Run installs one at a time.",
        );
      }
    }
  }

  /** A script that runs in a shell of its own: its `cd` ends with it. */
  private readNestedScript(script: string, dialect: Dialect, depth: number): void {
    const leave = this.paths.folders.enterSubshell();
    this.readScript(script, dialect, depth + 1);
    leave();
  }

  private checkText({ problems, functions }: LexResult): void {
    if (problems.length > 0 || functions.length > 0) this.findings.noteNotPlain();
    if (problems.length > 0 && this.facts.mentionsManager) {
      this.findings.refuse(`Command text could not be read safely (${problems[0]}).`);
    }
    if (functions.some((name) => ALL_PACKAGE_MANAGERS.has(name.toLowerCase()) || /^safe-chain/i.test(name))) {
      this.findings.refuse("Shell function redefinition for a package manager can shadow Safe Chain shims.");
    }
  }

  private readSegment(call: ProgramCall, previous: StartedCall | null, depth: number): void {
    const { segment } = call;
    this.facts.variables.note(call);
    this.noteSegment(call);
    const tampering = findTampering(call, previous, this.paths, this.facts.mentionsManager);
    if (tampering) {
      this.findings.tampering.push(tampering);
      this.findings.noteOtherProgram();
      return;
    }
    this.readSubstitutions(call, depth);
    if (segment.dynamicCall && this.maySplitManagerName) {
      this.findings.refuse("The program name is computed ('& (...)') next to a package manager command.");
    }
    if (startsProgram(call)) this.readProgram(call, depth);
    else if (segment.words.length > 0 || segment.dynamicCall) this.findings.noteOtherProgram();
  }

  /** `cd x`: later relative paths are read from there. */
  private followFolder(call: ProgramCall, subshellsAreKnown: boolean): void {
    const change = findFolderChange(call);
    if (change === "back") this.paths.folders.goBack();
    if (change === null || change === "back") return;
    const mayNotRun = call.via.has("other") || /^(?:\|\|?|\|?&|&>)$/.test(call.segment.precedingOperator);
    const values = this.facts.variables.expand(change);
    this.paths.folders.enter(values.length > 0 ? values : [change], subshellsAreKnown && !mayNotRun);
  }

  private noteSegment({ segment, env, via, program, argTexts }: ProgramCall): void {
    if (env.length > 0 || segment.assigns.length > 0 || via.size > 0 || segment.stdin.length > 0) {
      this.findings.noteNotPlain();
    }
    if (writesFile(segment)) {
      this.findings.noteOutputUse();
      this.findings.noteNotPlain();
    }
    if (segment.words.length === 0) return;
    this.findings.segments.push({
      raw: segment.raw,
      tokens: segment.words.map((word) => word.text),
      envAssignments: env.map(({ name, value }) => `${name}=${value}`),
      executable: program?.text ?? "",
      args: argTexts,
      precedingOperator: segment.precedingOperator,
    });
  }

  /** Commands in `$(...)` and backticks, which run before the segment does. */
  private readSubstitutions({ segment, dialect }: ProgramCall, depth: number): void {
    if (segment.substitutions.length === 0) return;
    this.findings.noteNotPlain();
    const installsBefore = this.findings.invocations.length;
    for (const script of segment.substitutions) {
      this.readNestedScript(script, dialect === "cmd" ? "bash" : dialect, depth);
    }
    if (this.findings.invocations.length > installsBefore) {
      this.findings.refuse("Package install inside a command substitution cannot be safely wrapped.");
    }
  }

  /** The first line that fits decides. Each one is only right after the ones above it. */
  private readProgram(call: StartedCall, depth: number): void {
    const { name, program, args, argTexts } = call;
    const shell = findShell(name, args);
    const entryPoint = INTERPRETERS.has(name) ? findNodeEntryPoint(argTexts, this.facts.budget) : null;

    // Is it a program, and do we know its name? If not, `name` means nothing
    if (isPrintedValue(call)) this.findings.noteOtherProgram();
    else if (isComputed(program)) this.readComputedName(call);
    else if (isDisguisedManager(call)) {
      this.findings.refuse(`Obfuscated package manager token ('${program.raw}') detected.`);
    }
    // Does it run text that we can read? Code comes before `readPython`, which only looks for `-m`
    else if (runsInstallFromCode(call)) this.findings.refuse(CODE_INSTALLS);
    else if (EVALUATORS.has(name)) this.readEvaluator(call, depth);
    else if (shell) this.readShell(call, shell, depth);
    // Is it a package manager, by its name or by its file?
    else if (isPythonBinary(name)) readPython(call, this.facts, this.findings);
    else if (entryPoint) addEntryPoint(call, entryPoint.tool, entryPoint.reason, this.findings);
    else if (name === "corepack") readCorepack(call, this.findings);
    else if (ALL_PACKAGE_MANAGERS.has(name)) readPackageManager(call, this.facts, this.findings);
    // Everything else, which may still have an install in its arguments
    else this.readOtherProgram(call, depth);
  }

  /** `$p install x`, `n?m install x` */
  private readComputedName({ program, argTexts }: StartedCall): void {
    this.findings.noteOtherProgram();
    if (couldBeManager(program, argTexts, this.facts)) {
      this.findings.refuse(`The program name '${program.raw}' cannot be verified next to a package install.`);
    }
  }

  /** `eval 'npm i x'`, and `iex -Command 'npm i x'` in PowerShell */
  private readEvaluator({ name, argTexts, segment, dialect }: StartedCall, depth: number): void {
    this.findings.noteOtherProgram();
    const parts =
      name === "eval" ? argTexts : argTexts.map((arg) => arg.replace(/^-c(?:o(?:m\w*)?)?:?/i, ""));
    const script = parts.join(" ").trim();
    if (script) {
      this.readScript(script, dialect, depth + 1);
    } else if (readsPipe(segment) && this.facts.mentionsManager) {
      this.findings.refuse("Piping command text into a shell interpreter.");
    }
  }

  private readShell({ segment, program }: StartedCall, shell: NestedShell, depth: number): void {
    const { mentionsManager } = this.facts;
    this.findings.noteOtherProgram();
    const script = readShellScript(shell);
    if (script.encoded) {
      this.findings.refuse("Encoded PowerShell command (-EncodedCommand) prevents Safe Chain inspection.");
      return;
    }
    if (script.staysOpen) this.findings.opensInteractiveShell = true;
    if (script.text !== null) {
      this.readNestedScript(script.text, shell.dialect, depth);
      if (script.parameters.some(mentionsPackageManager)) {
        this.findings.refuse(
          `Package manager passed as a parameter to '${program.text} -c' cannot be verified.`,
        );
      }
      return;
    }
    for (const input of segment.stdin) this.readNestedScript(input, shell.dialect, depth);
    const readsUnknownPipe = readsPipe(segment) && segment.stdin.length === 0;
    if (readsUnknownPipe && !script.inFile && mentionsManager) {
      this.findings.refuse(
        "Piping command text containing a package manager directly into a shell interpreter.",
      );
    }
    if (shell.args.some((arg) => arg.dynamic) && mentionsManager) {
      this.findings.refuse(
        `Script passed to '${program.text}' cannot be read next to a package manager command.`,
      );
    }
    if (!script.inFile && !hasInput(segment) && !isHelpOrVersionOnly(shell.args.map((arg) => arg.text))) {
      this.findings.opensInteractiveShell = true;
    }
  }

  private readOtherProgram(call: StartedCall, depth: number): void {
    const { name, args, segment } = call;
    if (isUnprefixed(call)) {
      if (NAVIGATION.has(name) && segment.substitutions.length === 0) {
        if (args.length !== 1 || args.some(isComputed)) this.findings.noteNotPlain();
        return;
      }
      if (OUTPUT_FILTERS.has(name) && segment.precedingOperator === "|" && !writesFile(segment)) {
        this.readOutputFilter(call);
        return;
      }
    }
    this.findings.noteOtherProgram();
    const evasion = findUnverifiedWrapper(call, this.facts);
    if (evasion) {
      this.findings.refuse(evasion);
      return;
    }
    const installsBefore = this.findings.invocations.length;
    for (const script of findWrappedScripts(call)) {
      this.readNestedScript(script.text, script.dialect, depth);
    }
    if (this.findings.invocations.length > installsBefore) {
      this.findings.refuse(
        `Unmodeled wrapper '${call.program.text}' around an install cannot be safely verified or rewritten.`,
      );
    }
  }

  /** `npm i x | tail -5`: harmless, unless the filter is told to read something else. */
  private readOutputFilter({ name, args }: StartedCall): void {
    this.findings.noteOutputUse();
    const operands = args.filter((arg) => isComputed(arg) || !/^(?:-[\w-]+|\d+)$/.test(arg.text));
    const isPattern = name === "grep" && operands.length === 1 && !operands.some(isComputed);
    if (operands.length > 0 && !isPattern) this.findings.noteNotPlain();
  }
}

const writesFile = ({ redirects }: Segment): boolean => redirects.some((redirect) => redirect.writesFile);

/** Something else than the user's keyboard feeds the program. */
const hasInput = (segment: Segment): boolean =>
  readsPipe(segment) || segment.stdin.length > 0 || segment.redirects.some(({ op }) => op === "<");
