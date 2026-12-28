/** Reads a call to a package manager, started by its name or through Python: does it fetch something? */
import {
  detectSubcommand,
  findNonRegistrySource,
  findUnsafeInstallFlag,
  hasPlainArguments,
  isHelpOrVersionOnly,
  PYTHON_MODULE_MANAGERS,
  subcommandIndex,
} from "../tools.ts";
import type { CommandFacts } from "./command-facts.ts";
import type { Findings, Verdict } from "./findings.ts";
import { findInstallBehindManager } from "./hidden-installs.ts";
import { type EntryPoint, findPythonEntryPoint, findPythonTarget } from "./interpreters.ts";
import { describeEntryPoint, describeInstall, type Install } from "./invocations.ts";
import { baseName, hasPath, isComputed, normalizeExecutableName } from "./names.ts";
import { isAliasEscape, readsPipe, type StartedCall } from "./program-call.ts";
import { set } from "./programs.ts";

/** `npm install x` */
export function readPackageManager(call: StartedCall, facts: CommandFacts, findings: Findings): Verdict {
  const { name: tool, program, args, argTexts, via } = call;
  const subcommandAt = subcommandIndex(tool, argTexts);
  const subcommandWord = args[subcommandAt];
  if (subcommandWord && isComputed(subcommandWord) && !via.has("safe-chain")) {
    return findings.refuse(`Subcommand '${subcommandWord.raw}' of ${tool} cannot be verified.`);
  }
  const subcommand = detectSubcommand(tool, argTexts);
  if (subcommand) {
    const install = {
      tool,
      subcommand,
      args: argTexts,
      program: via.has("corepack") ? "corepack" : baseName(program.text),
      label: program.text,
      isEscaped: isAliasEscape(call),
      isReadable: program.raw === tool && !args.some(isComputed),
    };
    return addInstall(call, install, facts, findings);
  }
  const evasion = findInstallBehindManager(call, subcommandAt, facts);
  if (evasion) return findings.refuse(evasion);
  // `./npm --version` still runs a file from the workspace
  return isHelpOrVersionOnly(argTexts) && !hasPath(program.text) ? "unusual" : "other";
}

/** `python -m pip install x`, and Python itself */
export function readPython(call: StartedCall, facts: CommandFacts, findings: Findings): Verdict {
  const { segment, argTexts } = call;
  const target = findPythonTarget(argTexts);
  const entryPoint = target && "script" in target ? findPythonEntryPoint(target.script, target.args) : null;
  if (entryPoint) return addEntryPoint(call, entryPoint, findings);
  if (argTexts.length === 0 && segment.stdin.length === 0 && !readsPipe(segment)) {
    findings.opensInteractiveShell = true;
  }
  if (target && "module" in target) {
    return readPythonModule(call, target.module, target.args, facts, findings);
  }
  return "other";
}

function readPythonModule(
  call: StartedCall,
  module: string,
  args: string[],
  facts: CommandFacts,
  findings: Findings,
): Verdict {
  const { program, segment, argTexts } = call;
  const tool = normalizeExecutableName(module.split(".")[0] ?? "");
  const subcommand = PYTHON_MODULE_MANAGERS.has(tool) ? detectSubcommand(tool, args) : null;
  if (!subcommand) return "other";
  if (/[.$`]/.test(module)) {
    const reason = `Module '${module}' bypasses Safe Chain shims.`;
    return addEntryPoint(call, { tool, subcommand, reason }, findings);
  }
  const texts = new Set(args);
  const hasComputed = segment.words.some((word) => isComputed(word) && texts.has(word.text));
  const install = {
    tool,
    subcommand,
    args,
    program: baseName(program.text),
    label: `${program.text} -m ${tool}`,
    isEscaped: program.raw.startsWith("\\"),
    isReadable: /^python3?$/.test(program.raw) && argTexts[0] === "-m" && !hasComputed,
  };
  return addInstall(call, install, facts, findings);
}

const COREPACK_DOWNLOADS = set("use up install prepare hydrate pack");

/** Commands of corepack itself. `corepack pnpm add x` was already read as `pnpm`. */
export function readCorepack({ program, segment, argTexts }: StartedCall, findings: Findings): Verdict {
  const subcommand = argTexts.find((arg) => !arg.startsWith("-"))?.toLowerCase();
  if (subcommand !== undefined && COREPACK_DOWNLOADS.has(subcommand)) {
    findings.invocations.push({
      tool: "corepack",
      program: "corepack",
      written: program.text,
      subcommand,
      segment: segment.raw,
      isExplicitBypass: false,
    });
  }
  return "other";
}

function addInstall(call: StartedCall, install: Install, facts: CommandFacts, findings: Findings): Verdict {
  const { tampering, warnings, invocations } = findings;
  const { raw, substitutions } = call.segment;
  const flag = findUnsafeInstallFlag(install.tool, install.args);
  if (flag) tampering.push(`Inline registry override flag '${flag}' in '${raw}' is not permitted.`);
  if (call.via.has("sudo")) {
    findings.refuse(`'sudo' resets PATH via secure_path and defeats Safe Chain shims for '${raw}'.`);
  }
  if (substitutions.length > 0) findings.refuse("Command substitution alongside a package manager command.");
  const source = findNonRegistrySource(install.args);
  if (source) {
    warnings.push(
      `'${source}' does not come from a package registry, so Safe Chain may not be able to check it.`,
    );
  }
  // `safe-chain npm i x` is checked already: there is nothing to rewrite
  if (!call.via.has("safe-chain")) invocations.push(describeInstall(call, install, facts.folders));
  return install.isReadable && hasPlainArguments(install.tool, install.args) ? "plain" : "unusual";
}

/** A package manager started as a file, which no shim can see. */
export function addEntryPoint(call: StartedCall, entryPoint: EntryPoint, findings: Findings): Verdict {
  findings.invocations.push(describeEntryPoint(call, entryPoint));
  return "unusual";
}
