/** Reads a call to a package manager, started by its name or through Python: does it fetch something? */
import {
  detectSubcommand,
  findNonRegistrySource,
  findUnsafeInstallFlag,
  isHelpOrVersionOnly,
  isSimpleInstall,
  PYTHON_MODULE_MANAGERS,
  subcommandIndex,
} from "../tools.ts";
import type { CommandFacts } from "./command-facts.ts";
import type { Findings } from "./findings.ts";
import { findInstallBehindManager } from "./hidden-installs.ts";
import { findPythonTarget, isManagerScript } from "./interpreters.ts";
import { describeEntryPoint, describeInstall, type Install } from "./invocations.ts";
import { extractRawBinaryName, hasPath, isComputed, normalizeExecutableName } from "./names.ts";
import { isAliasEscape, type StartedCall } from "./program-call.ts";
import { set } from "./programs.ts";

/** `npm install x` */
export function readPackageManager(call: StartedCall, facts: CommandFacts, findings: Findings): void {
  const { name: tool, program, args, argTexts, via } = call;
  const subcommandAt = subcommandIndex(tool, argTexts);
  const subcommandWord = args[subcommandAt];
  if (subcommandWord && isComputed(subcommandWord) && !via.has("safe-chain")) {
    findings.refuse(`Subcommand '${subcommandWord.raw}' of ${tool} cannot be verified.`);
    return;
  }
  const subcommand = detectSubcommand(tool, argTexts);
  if (subcommand) {
    const install = {
      tool,
      subcommand,
      args: argTexts,
      actualBinary: via.has("corepack") ? "corepack" : extractRawBinaryName(program.text),
      label: program.text,
      isEscaped: isAliasEscape(call),
      isPlain: program.raw === tool && !args.some(isComputed),
    };
    addInstall(call, install, facts, findings);
    return;
  }
  // `./npm --version` still runs a file from the workspace
  if (isHelpOrVersionOnly(argTexts) && !hasPath(program.text)) findings.noteNotPlain();
  else findings.noteOtherProgram();
  const evasion = findInstallBehindManager(call, subcommandAt, facts);
  if (evasion) findings.evasions.push(evasion);
}

/** `python -m pip install x`, and Python itself */
export function readPython(call: StartedCall, facts: CommandFacts, findings: Findings): void {
  const { segment, argTexts } = call;
  const target = findPythonTarget(argTexts);
  if (target && "script" in target && isManagerScript(target.script, target.args)) {
    const reason = `Running '${target.script}' through Python bypasses Safe Chain shims.`;
    addEntryPoint(call, normalizeExecutableName(target.script), reason, findings);
    return;
  }
  if (argTexts.length === 0 && segment.stdin.length === 0 && !segment.precedingOperator.startsWith("|")) {
    findings.opensInteractiveShell = true;
  }
  if (target && "module" in target) readPythonModule(call, target.module, target.args, facts, findings);
  else findings.noteOtherProgram();
}

function readPythonModule(
  call: StartedCall,
  module: string,
  args: string[],
  facts: CommandFacts,
  findings: Findings,
): void {
  const { program, segment, argTexts } = call;
  const tool = normalizeExecutableName(module.split(".")[0] ?? "");
  const subcommand = PYTHON_MODULE_MANAGERS.has(tool) ? detectSubcommand(tool, args) : null;
  if (!subcommand) {
    findings.noteOtherProgram();
    return;
  }
  if (/[.$`]/.test(module)) {
    addEntryPoint(call, tool, `Module '${module}' bypasses Safe Chain shims.`, findings);
    return;
  }
  const texts = new Set(args);
  const isReadable = !segment.words.some((word) => isComputed(word) && texts.has(word.text));
  const install = {
    tool,
    subcommand,
    args,
    actualBinary: extractRawBinaryName(program.text),
    label: `${program.text} -m ${tool}`,
    isEscaped: program.raw.startsWith("\\"),
    isPlain: /^python3?$/.test(program.raw) && argTexts[0] === "-m" && isReadable,
  };
  addInstall(call, install, facts, findings);
}

const COREPACK_DOWNLOADS = set("use up install prepare hydrate pack");

/** Commands of corepack itself. `corepack pnpm add x` was already read as `pnpm`. */
export function readCorepack({ program, segment, argTexts }: StartedCall, findings: Findings): void {
  findings.noteOtherProgram();
  const subcommand = argTexts.find((arg) => !arg.startsWith("-"))?.toLowerCase();
  if (subcommand === undefined || !COREPACK_DOWNLOADS.has(subcommand)) return;
  findings.invocations.push({
    tool: "corepack",
    actualBinary: "corepack",
    rawExecutable: program.text,
    subcommand,
    segment: segment.raw,
    isExplicitBypass: false,
  });
}

function addInstall(call: StartedCall, install: Install, facts: CommandFacts, findings: Findings): void {
  const { tampering, evasions, warnings, invocations } = findings;
  const { raw, substitutions } = call.segment;
  const flag = findUnsafeInstallFlag(install.tool, install.args);
  if (flag) tampering.push(`Inline registry override flag '${flag}' in '${raw}' is not permitted.`);
  if (call.via.has("sudo")) {
    evasions.push(`'sudo' resets PATH via secure_path and defeats Safe Chain shims for '${raw}'.`);
  }
  if (substitutions.length > 0) evasions.push("Command substitution alongside a package manager command.");
  const source = findNonRegistrySource(install.args);
  if (source) {
    warnings.push(
      `'${source}' does not come from a package registry, so Safe Chain may not be able to check it.`,
    );
  }
  if (!install.isPlain || !isSimpleInstall(install.tool, install.args)) findings.noteNotPlain();
  // `safe-chain npm i x` is checked already: there is nothing to rewrite
  if (!call.via.has("safe-chain")) invocations.push(describeInstall(call, install, facts.folders));
}

/** A package manager started as a file, which no shim can see. */
export function addEntryPoint(call: StartedCall, tool: string, reason: string, findings: Findings): void {
  findings.noteNotPlain();
  findings.invocations.push(describeEntryPoint(call, tool, reason));
}
