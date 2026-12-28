/** Reads a command segment by segment, and the scripts inside it, and collects what it finds. */
import { type Dialect, type LexResult, lex, type Segment } from "../lexer.ts";
import { type PathContext, withThisComputer } from "../protected.ts";
import { ALL_PACKAGE_MANAGERS, isHelpOrVersionOnly } from "../tools.ts";
import type { CommandAnalysis } from "../types.ts";
import type { CommandFacts } from "./command-facts.ts";
import { Findings, type Verdict } from "./findings.ts";
import { findFolderChange } from "./folder-changes.ts";
import { findUnverifiedWrapper, mayBeInstall } from "./hidden-installs.ts";
import { findNodeEntryPoint, runsInstallFromCode, runsWhatIsTyped } from "./interpreters.ts";
import { isComputed, isPythonBinary, mentionsPackageManager } from "./names.ts";
import { addEntryPoint, readCorepack, readPackageManager, readPython } from "./package-managers.ts";
import {
  isDisguisedManager,
  isExpression,
  isUnprefixed,
  type ProgramCall,
  readCall,
  readsPipe,
  type StartedCall,
  startsProgram,
} from "./program-call.ts";
import {
  EVALUATORS,
  INTERPRETERS,
  NAVIGATION,
  OUTPUT_FILTERS,
  OUTPUT_SAVERS,
  PATTERN_FILTERS,
} from "./programs.ts";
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

/** What can stand before a segment of a plain install. */
const PLAIN_OPERATORS: readonly string[] = ["", "&&", ";", "\n", "|"];
const VERB_AFTER_CALL = /\)[^\s)]*\s+(?:install|i|add|ci|dlx|exec|x|update|sync)\b/i;
/** PowerShell code made from a text, which can come from anywhere. */
const RUNS_TEXT = /\[scriptblock\]\s*::\s*create|\.InvokeScript\b/i;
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
    const computer = withThisComputer(context);
    const budget = new WorkBudget();
    this.command = command;
    this.facts = {
      folders: computer,
      mentionsManager: mentionsPackageManager(command),
      variables: new Variables(budget),
      budget,
    };
    this.paths = new ProtectedPaths(computer, this.facts.variables, budget);
    this.maySplitManagerName = this.facts.mentionsManager || VERB_AFTER_CALL.test(command);
  }

  analyze(dialect: Dialect): CommandAnalysis {
    const { invocations } = this.findings;
    if (this.facts.mentionsManager && RUNS_TEXT.test(this.command)) {
      this.findings.refuse(
        "PowerShell code made from text ([scriptblock]::Create) prevents Safe Chain inspection.",
      );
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

  /**
   * The whole command, or a script inside it: `depth` says how many shells it is in. `isFilledIn`: the
   * shell outside replaces variables in the text first, as in `iex $cmd`.
   */
  private readScript(script: string, dialect: Dialect, depth: number, isFilledIn = false): void {
    const { invocations } = this.findings;
    if (depth > MAX_NESTING_DEPTH) {
      this.findings.refuse(
        `Command nesting exceeded maximum safe depth (${MAX_NESTING_DEPTH}); refusing to fail open.`,
      );
      return;
    }
    this.facts.budget.spendOnReading(script);
    const lexed = lex(script, dialect);
    this.checkText(lexed);
    if (this.hasTooManyWords(lexed.segments)) return;

    const parentheses = findParentheses(script, dialect, lexed.segments);
    let previous: StartedCall | null = null;
    let afterBackground = false;
    const segments = isFilledIn ? lexed.segments.map(withProgramFromOutside) : lexed.segments;
    for (const [index, segment] of segments.entries()) {
      const { precedingOperator } = segment;
      this.paths.folders.startSegment(precedingOperator, parentheses?.[index]);
      if (precedingOperator === "&" || precedingOperator === "&>") afterBackground = true;
      const installsBefore = invocations.length;
      const call = readCall(segment, dialect, this.facts.folders);
      this.findings.addVerdict(this.readSegment(call, previous, depth));
      this.followFolder(call, parentheses !== null);
      previous = giverOfNames(previous, call);
      if (depth === 0 && afterBackground && invocations.length > installsBefore) {
        this.findings.refuse(
          "An install after a background '&' may not see the Safe Chain PATH. Run installs one at a time.",
        );
      }
    }
  }

  private hasTooManyWords(segments: Segment[]): boolean {
    for (const { words, redirects } of segments) this.wordCount += 1 + words.length + redirects.length;
    if (this.wordCount <= MAX_WORDS) return false;
    const reason = `Command has more than ${MAX_WORDS} words and cannot be checked in time.`;
    this.findings.refuse(`${reason} Split it, or pass the list in a file.`);
    return true;
  }

  /** A script that runs in a shell of its own: its `cd` ends with it. */
  private readNestedScript(script: string, dialect: Dialect, depth: number, isFilledIn = false): void {
    const leave = this.paths.folders.enterSubshell();
    this.readScript(script, dialect, depth + 1, isFilledIn);
    leave();
  }

  private checkText({ problems, functions }: LexResult): void {
    if (problems.length > 0 || functions.length > 0) this.findings.addVerdict("unusual");
    if (problems.length > 0 && this.facts.mentionsManager) {
      this.findings.refuse(`Command text could not be read safely (${problems[0]}).`);
    }
    if (functions.some((name) => ALL_PACKAGE_MANAGERS.has(name.toLowerCase()) || /^safe-chain/i.test(name))) {
      this.findings.refuse("Shell function redefinition for a package manager can shadow Safe Chain shims.");
    }
  }

  /** What this segment means for the installs in the command. Whatever is not recognized is `other`. */
  private readSegment(call: ProgramCall, previous: StartedCall | null, depth: number): Verdict {
    const { segment } = call;
    this.facts.variables.note(call);
    this.recordSegment(call);
    const tampering = findTampering(call, previous, this.paths, this.facts.mentionsManager);
    if (tampering) {
      this.findings.tampering.push(tampering);
      return "other";
    }
    this.readSubstitutions(call, depth);
    if (segment.dynamicCall && this.maySplitManagerName) {
      this.findings.refuse("The program name is computed ('& (...)') next to a package manager command.");
    }
    const isEmpty = segment.words.length === 0 && !segment.dynamicCall;
    const verdict = startsProgram(call) ? this.readProgram(call, depth) : isEmpty ? "plain" : "other";
    return verdict === "plain" && !isBare(call) ? "unusual" : verdict;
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

  private recordSegment({ segment, env, program, argTexts }: ProgramCall): void {
    if (segment.words.length === 0) return;
    this.findings.segments.push({
      raw: segment.raw,
      tokens: segment.words.map((word) => word.text),
      envAssignments: env.map(({ name, value }) => `${name}=${value}`),
      program: program?.text ?? "",
      args: argTexts,
      precedingOperator: segment.precedingOperator,
    });
  }

  /** Commands in `$(...)` and backticks, which run before the segment does. */
  private readSubstitutions({ segment, dialect }: ProgramCall, depth: number): void {
    const installsBefore = this.findings.invocations.length;
    for (const script of segment.substitutions) {
      this.readNestedScript(script, dialect === "cmd" ? "bash" : dialect, depth);
    }
    if (this.findings.invocations.length > installsBefore) {
      this.findings.refuse("Package install inside a command substitution cannot be safely wrapped.");
    }
  }

  /** The first line that fits decides. Each one is only right after the ones above it. */
  private readProgram(call: StartedCall, depth: number): Verdict {
    const { name, program, args, argTexts } = call;

    // Is it a program, and do we know its name? If not, `name` means nothing
    if (isExpression(call)) return "other";
    if (isComputed(program)) return this.readComputedName(call);
    if (isDisguisedManager(call)) {
      return this.findings.refuse(`Obfuscated package manager token ('${program.raw}') detected.`);
    }

    // Does it run text that we can read? Code comes before `readPython`, which only looks for `-m`
    if (runsInstallFromCode(call)) return this.findings.refuse(CODE_INSTALLS);
    if (EVALUATORS.has(name)) return this.readEvaluator(call, depth);
    const shell = findShell(name, args);
    if (shell) return this.readShell(call, shell, depth);
    if (runsWhatIsTyped(call) && !hasInput(call.segment)) this.findings.opensInteractiveShell = true;

    // Is it a package manager, by its name or by its file?
    if (isPythonBinary(name)) return readPython(call, this.facts, this.findings);
    const entryPoint = INTERPRETERS.has(name) ? findNodeEntryPoint(argTexts, this.facts.budget) : null;
    if (entryPoint) return addEntryPoint(call, entryPoint, this.findings);
    if (name === "corepack") return readCorepack(call, this.findings);
    if (ALL_PACKAGE_MANAGERS.has(name)) return readPackageManager(call, this.facts, this.findings);

    return readHarmlessProgram(call) ?? this.readOtherProgram(call, depth);
  }

  /** `$p install x`, `n?m install x` */
  private readComputedName(call: StartedCall): Verdict {
    if (!mayBeInstall(call, this.facts)) return "other";
    return this.findings.refuse(
      `The program name '${call.program.raw}' cannot be verified next to a package install.`,
    );
  }

  /** `eval 'npm i x'`, and `iex -Command 'npm i x'` in PowerShell */
  private readEvaluator({ name, args, argTexts, segment, dialect }: StartedCall, depth: number): Verdict {
    const parts =
      name === "eval" ? argTexts : argTexts.map((arg) => arg.replace(/^-c(?:o(?:m\w*)?)?:?/i, ""));
    const script = parts.join(" ").trim();
    if (script) {
      this.readScript(script, dialect, depth + 1, args.some(isComputed));
    } else if (readsPipe(segment) && this.facts.mentionsManager) {
      this.findings.refuse("Piping command text into a shell interpreter.");
    }
    return "other";
  }

  private readShell({ segment, program }: StartedCall, shell: NestedShell, depth: number): Verdict {
    const { mentionsManager } = this.facts;
    const script = readShellScript(shell);
    if (script.encoded) {
      return this.findings.refuse(
        "Encoded PowerShell command (-EncodedCommand) prevents Safe Chain inspection.",
      );
    }
    if (script.staysOpen) this.findings.opensInteractiveShell = true;
    if (script.text !== null) {
      this.readNestedScript(script.text, shell.dialect, depth, shell.args.some(isComputed));
      if (script.parameters.some(mentionsPackageManager)) {
        this.findings.refuse(
          `Package manager passed as a parameter to '${program.text} -c' cannot be verified.`,
        );
      }
      return "other";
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
    return "other";
  }

  private readOtherProgram(call: StartedCall, depth: number): "other" {
    const evasion = findUnverifiedWrapper(call, this.facts);
    if (evasion) return this.findings.refuse(evasion);
    const installsBefore = this.findings.invocations.length;
    for (const script of findWrappedScripts(call)) {
      this.readNestedScript(script.text, script.dialect, depth);
    }
    if (this.findings.invocations.length > installsBefore) {
      this.findings.refuse(
        `Unmodeled wrapper '${call.program.text}' around an install cannot be safely verified or rewritten.`,
      );
    }
    return "other";
  }
}

/** `cd app` before an install, or `| tail -5` after it. Null for every other program. */
function readHarmlessProgram(call: StartedCall): Verdict | null {
  const { name, args, segment } = call;
  if (!isUnprefixed(call)) return null;
  if (NAVIGATION.has(name) && segment.substitutions.length === 0) {
    return args.length === 1 && !args.some(isComputed) ? "plain" : "unusual";
  }
  if (OUTPUT_SAVERS.has(name) && readsPipe(segment)) return "unusual";
  if (OUTPUT_FILTERS.has(name) && readsPipe(segment) && !writesFile(segment)) {
    // A filter can be told to read something else than the output of the install
    const operands = args.filter((arg) => isComputed(arg) || !/^(?:-[\w-]+|\d+)$/.test(arg.text));
    const isPattern = PATTERN_FILTERS.has(name) && operands.length === 1 && !operands.some(isComputed);
    return operands.length === 0 || isPattern ? "plain" : "unusual";
  }
  return null;
}

/** A filter hands on what it gets: in `ls x | head -1 | xargs rm`, the names come from `ls`. */
function giverOfNames(previous: StartedCall | null, call: ProgramCall): StartedCall | null {
  const isFilter = readsPipe(call.segment) && OUTPUT_FILTERS.has(call.name);
  if (previous && isFilter) return previous;
  return startsProgram(call) ? call : null;
}

/** Nothing stands around the program: no variable, `sudo`, file, input or `$(...)`. */
function isBare({ segment, env, via }: ProgramCall): boolean {
  const { assigns, stdin, substitutions, precedingOperator } = segment;
  const isAlone = via.size === 0 && [env, assigns, stdin, substitutions].every((list) => list.length === 0);
  return isAlone && !writesFile(segment) && PLAIN_OPERATORS.includes(precedingOperator);
}

/** `$cmd` at the start of a text that is filled in outside can become the name of any program. */
function withProgramFromOutside(segment: Segment): Segment {
  const [program, ...args] = segment.words;
  if (!program?.text.startsWith("$")) return segment;
  return { ...segment, called: true, words: [{ ...program, dynamic: true }, ...args] };
}

const writesFile = ({ redirects }: Segment): boolean => redirects.some((redirect) => redirect.writesFile);

/** Something else than the user's keyboard feeds the program. */
const hasInput = (segment: Segment): boolean =>
  readsPipe(segment) || segment.stdin.length > 0 || segment.redirects.some(({ op }) => op === "<");
