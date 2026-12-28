/** Attempts to switch Safe Chain or this guard off, or to change where packages come from. */
import type { Word } from "../lexer.ts";
import { PROTECTED_LABEL } from "../protected.ts";
import { ALL_PACKAGE_MANAGERS, changesRegistryConfig } from "../tools.ts";
import { quote } from "./findings.ts";
import { findPythonTarget } from "./interpreters.ts";
import { isPythonBinary, normalizeExecutableName } from "./names.ts";
import { type ProgramCall, type StartedCall, startsProgram } from "./program-call.ts";
import { MAY_NAME_PROTECTED, NOT_SEARCHED, set } from "./programs.ts";
import { changesFileOfNeighbour, changesProtectedFile } from "./protected-files.ts";
import type { ProtectedPaths } from "./protected-paths.ts";

/** What the call tampers with, as a message, or null. The first check that finds something decides. */
export function findTampering(
  call: ProgramCall,
  previous: StartedCall | null,
  paths: ProtectedPaths,
  commandMentionsManager: boolean,
): string | null {
  return (
    overwritesProtectedFile(call, paths) ??
    removesSafeChain(call) ??
    changesGuardSetup(call, paths) ??
    replacesProtection(call) ??
    changesRegistry(call) ??
    removesShellWrapper(call) ??
    changesWrapperDrive(call, commandMentionsManager) ??
    (startsProgram(call) ? changesProtectedFile(call, paths) : null) ??
    (startsProgram(call) && previous ? changesFileOfNeighbour(previous, call, paths) : null)
  );
}

const lowerCased = (texts: string[]): string[] => texts.map((text) => text.toLowerCase());

/** `echo x > ~/.codex/hooks.json` */
function overwritesProtectedFile({ segment }: ProgramCall, paths: ProtectedPaths): string | null {
  for (const redirect of segment.redirects) {
    const hit = redirect.writesFile ? paths.classify(redirect.target) : null;
    if (hit?.relation === "inside") {
      const command = quote(segment.raw);
      return `Attempted to overwrite a ${PROTECTED_LABEL[hit.kind]} via redirection in ${command}.`;
    }
  }
  return null;
}

/** Programs whose words are only text, except these, which write files. */
const WRITERS = set("set-content add-content new-item ni touch mkdir");

function wordsOfProgram({ segment, name }: ProgramCall): Word[] {
  return NOT_SEARCHED.has(name) && !WRITERS.has(name) ? [] : segment.words;
}

/** `safe-chain teardown`, `npx safe-chain uninstall` */
function removesSafeChain(call: ProgramCall): string | null {
  const words = lowerCased(wordsOfProgram(call).map((word) => word.text));
  const at = words.findIndex((word) => normalizeExecutableName(word) === "safe-chain");
  const removes = words.slice(at + 1).some((word) => /^(?:uninstall|remove|teardown)$/.test(word));
  return at >= 0 && removes ? `Attempted to disable Aikido Safe Chain via ${quote(call.segment.raw)}.` : null;
}

/** `npx safe-chain-guard uninstall`, `node <guard>/dist/cli.js install`, but not with `--dry-run` */
function changesGuardSetup(call: ProgramCall, paths: ProtectedPaths): string | null {
  const words = wordsOfProgram(call);
  const texts = lowerCased(words.map((word) => word.text));
  const changes = words.some((word, at) => {
    if (!isGuardProgram(word, paths)) return false;
    const action = texts.slice(at + 1).find((text) => !text.startsWith("-"));
    return action === "uninstall" || (action === "install" && !texts.includes("--dry-run", at));
  });
  if (!changes) return null;
  const command = quote(call.segment.raw);
  return `Attempted to change safe-chain-guard's own setup via ${command}. Ask the user to run it.`;
}

function isGuardProgram(word: Word, paths: ProtectedPaths): boolean {
  const text = word.text.toLowerCase();
  if (/(?:^|[\\/])safe-chain-guard(?:@[^\\/]*)?$/.test(text)) return true;
  if (!/cli\.[jt]s$/.test(text)) return false;
  return text.includes("safe-chain-guard") || paths.classify(word)?.kind === "guard";
}

/** `npm rm -g safe-chain-guard`, `npm i -g @aikidosec/safe-chain` */
function replacesProtection({ segment, name, argTexts }: ProgramCall): string | null {
  if (!ALL_PACKAGE_MANAGERS.has(name)) return null;
  const words = lowerCased(argTexts);
  const target = words.find((word) => /^(?:safe-chain-guard|@aikidosec\/safe-chain)(?:@.*)?$/.test(word));
  const removes = words.some((word) => /^(?:uninstall|un|unlink|remove|rm|r)$/.test(word));
  const isGlobal = words.some((word) => /^(?:-g|--global|global|--location=global)$/.test(word));
  if (target === undefined || !(removes || isGlobal)) return null;
  return `Attempted to remove or replace '${target}' via ${quote(segment.raw)}. Ask the user to run it.`;
}

/** `npm config set registry ...`, `python -m pip config set global.index-url ...` */
function changesRegistry({ segment, name, argTexts }: ProgramCall): string | null {
  const target = isPythonBinary(name) ? findPythonTarget(argTexts) : null;
  const [tool, args] = target && "module" in target ? [target.module, target.args] : [name, argTexts];
  return ALL_PACKAGE_MANAGERS.has(tool) && changesRegistryConfig(tool, args)
    ? `Attempted to modify package registry configuration via ${quote(segment.raw)}.`
    : null;
}

/** `unalias npm`, `unset -f npm` */
function removesShellWrapper({ segment, name, argTexts }: ProgramCall): string | null {
  const removes = name === "unalias" || (name === "unset" && argTexts.includes("-f"));
  return removes && lowerCased(argTexts).some((arg) => ALL_PACKAGE_MANAGERS.has(arg) || arg === "-a")
    ? `Attempted to remove Safe Chain shell wrapper via ${quote(segment.raw)}.`
    : null;
}

/** PowerShell keeps functions and aliases in drives: `Remove-Item Function:\npm`. */
function changesWrapperDrive(
  { segment, name, argTexts }: ProgramCall,
  commandMentionsManager: boolean,
): string | null {
  if (MAY_NAME_PROTECTED.has(name)) return null;
  const changes = lowerCased(argTexts).some((arg) => {
    const [, drive, item] = /^(function|alias):\\?([\w.*?-]+)/.exec(arg) ?? [];
    if (item === undefined) return false;
    const mayBeWrapper = ALL_PACKAGE_MANAGERS.has(item) || /[*?]/.test(item);
    return mayBeWrapper || (drive === "alias" && commandMentionsManager);
  });
  return changes
    ? `Attempted to change a Safe Chain shell wrapper function via ${quote(segment.raw)}.`
    : null;
}
