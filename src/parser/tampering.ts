/** Attempts to switch Safe Chain or this guard off, or to change where packages come from. */
import type { Word } from "../lexer.ts";
import { PROTECTED_LABEL } from "../protected.ts";
import { ALL_PACKAGE_MANAGERS, changesRegistryConfig } from "../tools.ts";
import { quote } from "./findings.ts";
import type { ProgramCall } from "./program-call.ts";
import { INERT, READERS, set } from "./programs.ts";
import { changesProtectedFile } from "./protected-files.ts";
import type { ProtectedPaths } from "./protected-paths.ts";

/** What the call tampers with, as a message, or null. The first check that finds something decides. */
export function findTampering(
  call: ProgramCall,
  paths: ProtectedPaths,
  commandMentionsManager: boolean,
): string | null {
  return (
    overwritesProtectedFile(call, paths) ??
    switchesProtectionOff(call, paths) ??
    replacesProtection(call) ??
    changesRegistry(call) ??
    removesShellWrapper(call) ??
    changesWrapperDrive(call, commandMentionsManager) ??
    changesProtectedFile(call, paths)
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

/** Programs of the `INERT` list that do change files. */
const WRITERS = set("set-content add-content touch mkdir");
const SAFE_CHAIN = /(?:^|[\\/])safe-chain(?:\.exe|\.cmd)?$/;

/** `safe-chain teardown`, `npx safe-chain-guard uninstall`, `node <guard>/dist/cli.js install` */
function switchesProtectionOff({ segment, name }: ProgramCall, paths: ProtectedPaths): string | null {
  if (INERT.has(name) && !WRITERS.has(name)) return null;
  const command = quote(segment.raw);
  const words = lowerCased(segment.words.map((word) => word.text));
  const lastRemoval = words.findLastIndex((word) => /^(?:uninstall|remove|teardown)$/.test(word));
  const lastDryRun = words.lastIndexOf("--dry-run");
  let action = ""; // the next word that is not an option
  for (const [at, word] of [...segment.words.entries()].reverse()) {
    const text = word.text.toLowerCase();
    if (lastRemoval > at && SAFE_CHAIN.test(text)) {
      return `Attempted to disable Aikido Safe Chain via ${command}.`;
    }
    const changesSetup = action === "uninstall" || (action === "install" && lastDryRun < at);
    if (changesSetup && isGuardProgram(word, paths)) {
      return `Attempted to change safe-chain-guard's own setup via ${command}. Ask the user to run it.`;
    }
    if (!text.startsWith("-")) action = text;
  }
  return null;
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

/** `npm config set registry ...` */
function changesRegistry({ segment, name, argTexts }: ProgramCall): string | null {
  return ALL_PACKAGE_MANAGERS.has(name) && changesRegistryConfig(name, argTexts)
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
  if (READERS.has(name)) return null;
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
