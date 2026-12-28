/** Reads a command segment by segment, and the scripts inside it, and collects what it finds. */
import { type Dialect, type LexResult, lex, type Segment } from "../lexer.ts";
import { defaultPathContext, type PathContext } from "../protected.ts";
import { ALL_PACKAGE_MANAGERS, isHelpOrVersionOnly } from "../tools.ts";
import type { CommandAnalysis } from "../types.ts";
import type { CommandFacts } from "./command-facts.ts";
import { Findings } from "./findings.ts";
import { couldBeManager, findUnverifiedWrapper } from "./hidden-installs.ts";
import { findNodeEntryPoint, runsInstallFromCode } from "./interpreters.ts";
import { isComputed, isPythonBinary, mentionsPackageManager } from "./names.ts";
import { addEntryPoint, readCorepack, readPackageManager, readPython } from "./package-managers.ts";
import {
  isDisguisedManager,
  isPrintedValue,
  isUnprefixed,
  type ProgramCall,
  readCall,
  type StartedCall,
  startsProgram,
} from "./program-call.ts";
import { EVALUATORS, INTERPRETERS, NAVIGATION, OUTPUT_FILTERS } from "./programs.ts";
import { ProtectedPaths } from "./protected-paths.ts";
import { findShell, type NestedShell, readShellScript } from "./shells.ts";
import { findTampering } from "./tampering.ts";
import { Variables } from "./variables.ts";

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
const VERB_AFTER_CALL = /\)\S{0,40}\s+(?:install|i|add|ci|dlx|exec|x|update|sync)\b/i;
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
    this.command = command;
    this.paths = new ProtectedPaths(pathContext);
    this.facts = {
      folders: { ...context, homeDir: pathContext.homeDir },
      mentionsManager: mentionsPackageManager(command),
      variables: new Variables(),
    };
    this.maySplitManagerName = this.facts.mentionsManager || VERB_AFTER_CALL.test(command);
  }

  analyze(dialect: Dialect): CommandAnalysis {
    const { evasions, invocations } = this.findings;
    if (this.facts.mentionsManager && /\[scriptblock\]\s*::\s*create/i.test(this.command)) {
      evasions.push("Dynamic PowerShell [scriptblock]::Create prevents Safe Chain inspection.");
    }
    this.readScript(this.command, dialect, 0);
    if (invocations.length > 0) this.checkVariables();
    if (this.findings.depthExceeded) {
      evasions.push(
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
      this.findings.evasions.push(
        "Inline PATH override in a package manager command can defeat Safe Chain shims.",
      );
    }
  }

  /** The whole command, or a script inside it: `depth` says how many shells it is in. */
  private readScript(script: string, dialect: Dialect, depth: number): void {
    const { evasions, invocations } = this.findings;
    if (depth > MAX_NESTING_DEPTH) {
      this.findings.depthExceeded = true;
      this.findings.noteOtherProgram();
      return;
    }
    const lexed = lex(script, dialect);
    this.checkText(lexed);
    for (const { words, redirects } of lexed.segments) this.wordCount += 1 + words.length + redirects.length;
    if (this.wordCount > MAX_WORDS) {
      const reason = `Command has more than ${MAX_WORDS} words and cannot be checked in time.`;
      this.findings.refuse(`${reason} Split it, or pass the list in a file.`);
      return;
    }

    let afterBackground = false;
    for (const segment of lexed.segments) {
      const { precedingOperator } = segment;
      if (precedingOperator === "&" || precedingOperator === "&>") afterBackground = true;
      if (!PLAIN_OPERATORS.includes(precedingOperator)) this.findings.noteNotPlain();
      const installsBefore = invocations.length;
      this.readSegment(segment, dialect, depth);
      if (depth === 0 && afterBackground && invocations.length > installsBefore) {
        evasions.push(
          "An install after a background '&' may not see the Safe Chain PATH. Run installs one at a time.",
        );
      }
    }
  }

  private checkText({ problems, functions }: LexResult): void {
    const { evasions } = this.findings;
    if (problems.length > 0 || functions.length > 0) this.findings.noteNotPlain();
    if (problems.length > 0 && this.facts.mentionsManager) {
      evasions.push(`Command text could not be read safely (${problems[0]}).`);
    }
    if (functions.some((name) => ALL_PACKAGE_MANAGERS.has(name.toLowerCase()) || /^safe-chain/i.test(name))) {
      evasions.push("Shell function redefinition for a package manager can shadow Safe Chain shims.");
    }
  }

  private readSegment(segment: Segment, dialect: Dialect, depth: number): void {
    const call = readCall(segment, dialect, this.facts.folders);
    this.facts.variables.note(call);
    this.noteSegment(call);
    const tampering = findTampering(call, this.paths, this.facts.mentionsManager);
    if (tampering) {
      this.findings.tampering.push(tampering);
      this.findings.noteOtherProgram();
      return;
    }
    this.readSubstitutions(call, depth);
    if (segment.dynamicCall && this.maySplitManagerName) {
      this.findings.evasions.push(
        "The program name is computed ('& (...)') next to a package manager command.",
      );
    }
    if (startsProgram(call)) this.readProgram(call, depth);
    else if (segment.words.length > 0 || segment.dynamicCall) this.findings.noteOtherProgram();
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
      this.readScript(script, dialect === "cmd" ? "bash" : dialect, depth + 1);
    }
    if (this.findings.invocations.length > installsBefore) {
      this.findings.evasions.push("Package install inside a command substitution cannot be safely wrapped.");
    }
  }

  private readProgram(call: StartedCall, depth: number): void {
    const { name, program, args, argTexts } = call;
    const shell = findShell(name, args);
    const entryPoint = INTERPRETERS.has(name) ? findNodeEntryPoint(argTexts) : null;

    if (isPrintedValue(call)) this.findings.noteOtherProgram();
    else if (isComputed(program)) this.readComputedName(call);
    else if (isDisguisedManager(call))
      this.findings.refuse(`Obfuscated package manager token ('${program.raw}') detected.`);
    else if (runsInstallFromCode(call)) this.findings.refuse(CODE_INSTALLS);
    else if (EVALUATORS.has(name)) this.readEvaluator(call, depth);
    else if (shell) this.readShell(call, shell, depth);
    else if (isPythonBinary(name)) readPython(call, this.facts, this.findings);
    else if (entryPoint) addEntryPoint(call, entryPoint.tool, entryPoint.reason, this.findings);
    else if (name === "corepack") readCorepack(call, this.findings);
    else if (ALL_PACKAGE_MANAGERS.has(name)) readPackageManager(call, this.facts, this.findings);
    else this.readOtherProgram(call);
  }

  /** `$p install x`, `n?m install x` */
  private readComputedName({ program, argTexts }: StartedCall): void {
    this.findings.noteOtherProgram();
    if (couldBeManager(program, argTexts, this.facts)) {
      this.findings.evasions.push(
        `The program name '${program.raw}' cannot be verified next to a package install.`,
      );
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
      this.findings.evasions.push("Piping command text into a shell interpreter.");
    }
  }

  private readShell({ segment, program }: StartedCall, shell: NestedShell, depth: number): void {
    const { evasions } = this.findings;
    const { mentionsManager } = this.facts;
    this.findings.noteOtherProgram();
    const script = readShellScript(shell);
    if (script.encoded) {
      evasions.push("Encoded PowerShell command (-EncodedCommand) prevents Safe Chain inspection.");
      return;
    }
    if (script.staysOpen) this.findings.opensInteractiveShell = true;
    if (script.text !== null) {
      this.readScript(script.text, shell.dialect, depth + 1);
      if (script.parameters.some(mentionsPackageManager)) {
        evasions.push(`Package manager passed as a parameter to '${program.text} -c' cannot be verified.`);
      }
      return;
    }
    for (const input of segment.stdin) this.readScript(input, shell.dialect, depth + 1);
    const readsUnknownPipe = readsPipe(segment) && segment.stdin.length === 0;
    if (readsUnknownPipe && !script.inFile && mentionsManager) {
      evasions.push("Piping command text containing a package manager directly into a shell interpreter.");
    }
    if (shell.args.some((arg) => arg.dynamic) && mentionsManager) {
      evasions.push(`Script passed to '${program.text}' cannot be read next to a package manager command.`);
    }
    if (!script.inFile && !hasInput(segment) && !isHelpOrVersionOnly(shell.args.map((arg) => arg.text))) {
      this.findings.opensInteractiveShell = true;
    }
  }

  private readOtherProgram(call: StartedCall): void {
    const { name, segment } = call;
    if (isUnprefixed(call)) {
      if (NAVIGATION.has(name) && segment.substitutions.length === 0) {
        this.changeFolder(call);
        return;
      }
      if (OUTPUT_FILTERS.has(name) && segment.precedingOperator === "|" && !writesFile(segment)) {
        this.readOutputFilter(call);
        return;
      }
    }
    this.findings.noteOtherProgram();
    const evasion = findUnverifiedWrapper(call, this.facts);
    if (evasion) this.findings.evasions.push(evasion);
  }

  /** `cd app`: later relative paths are read from there. */
  private changeFolder({ args }: StartedCall): void {
    const folder = args.find((arg) => !/^-(?:Path|LiteralPath)$/i.test(arg.text));
    if (args.length !== 1 || (folder && isComputed(folder))) this.findings.noteNotPlain();
    if (folder && !isComputed(folder) && folder.text !== "-") this.paths.enterFolder(folder.text);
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

const readsPipe = ({ precedingOperator }: Segment): boolean =>
  precedingOperator === "|" || precedingOperator === "|&";

/** Something else than the user's keyboard feeds the program. */
const hasInput = (segment: Segment): boolean =>
  readsPipe(segment) || segment.stdin.length > 0 || segment.redirects.some(({ op }) => op === "<");
