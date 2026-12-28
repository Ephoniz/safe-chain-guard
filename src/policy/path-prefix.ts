import type { SafeChainInstallInfo, ShellFlavor } from "../types.ts";
import { PLAIN_TOOL_NAME, shimsFor } from "./install.ts";

/**
 * The text that hybrid mode puts before an install. It has two parts:
 *
 * 1. Remove shell functions called `npm`, `pip`..., because a function wins over PATH.
 * 2. Put the shims and Safe Chain first on PATH.
 */

/** `C:\Users\pam` as Git Bash writes it: `/c/Users/pam`. */
export function toPosixPath(p: string): string {
  const [, drive, rest = ""] = /^([A-Za-z]):[\\/](.*)$/.exec(p) ?? [];
  return drive ? `/${drive.toLowerCase()}/${rest.replace(/\\/g, "/")}` : p.replace(/\\/g, "/");
}

const quoteForPowerShell = (text: string): string => `"${text.replace(/[`"$]/g, (char) => `\`${char}`)}"`;

const quoteForBash = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`;

/** Always the same text on one computer: that is how a wrapped command is recognized. */
function pathStatement(info: SafeChainInstallInfo, shell: ShellFlavor, platform: NodeJS.Platform): string {
  const shims = shimsFor(info, platform, shell).folder;
  if (shell === "powershell") {
    const separator = platform === "win32" ? ";" : ":";
    return `$env:PATH = ${quoteForPowerShell([shims, info.binDir, ""].join(separator))} + $env:PATH; `;
  }
  return `export PATH=${quoteForBash(`${toPosixPath(shims)}:${toPosixPath(info.binDir)}`)}:"$PATH" && `;
}

/** Empty when no name is safe to write in a command. */
function removeFunctionsStatement(tools: string[], shell: ShellFlavor): string {
  const names = [...new Set(tools.filter((tool) => PLAIN_TOOL_NAME.test(tool)))];
  if (names.length === 0) return "";
  if (shell === "powershell") {
    const functions = names.map((name) => `Function:\\${name}`).join(",");
    return `Remove-Item ${functions} -ErrorAction SilentlyContinue;`;
  }
  return `unset -f ${names.join(" ")} 2>/dev/null || true;`;
}

export function buildSafeChainPrefix(
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
  tools: string[] = [],
  platform: NodeJS.Platform = process.platform,
): string {
  const removal = removeFunctionsStatement(tools, shell);
  return (removal && `${removal} `) + pathStatement(info, shell, platform);
}

/**
 * The prefix for a place after `. venv/bin/activate && `. In bash the first part stands in braces, or
 * its `|| true` would also hide a failed activation, and the install would go on without it.
 */
export function buildPrefixAfterActivation(
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
  tools: string[],
  platform: NodeJS.Platform,
): string {
  const removal = removeFunctionsStatement(tools, shell);
  if (shell === "powershell" || !removal) return buildSafeChainPrefix(info, shell, tools, platform);
  return `{ ${removal} } && ${pathStatement(info, shell, platform)}`;
}

export function prependSafeChainPath(
  command: string,
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
  tools: string[] = [],
  platform: NodeJS.Platform = process.platform,
): string {
  return buildSafeChainPrefix(info, shell, tools, platform) + command;
}

const BASH_REMOVE_FUNCTIONS = String.raw`unset -f [a-z0-9._-]+(?: [a-z0-9._-]+)* 2>/dev/null \|\| true;`;

/** The first part of the prefix, for any tools. After a virtualenv activation it stands in braces. */
const REMOVES_FUNCTIONS: Record<ShellFlavor, RegExp> = {
  bash: new RegExp(`^(?:${BASH_REMOVE_FUNCTIONS} |\\{ ${BASH_REMOVE_FUNCTIONS} \\} && )`),
  powershell:
    /^Remove-Item Function:\\[a-z0-9._-]+(?:,Function:\\[a-z0-9._-]+)* -ErrorAction SilentlyContinue; /,
};

/**
 * The command without the prefix, or null when it has none. Only the exact text for the folders of
 * this computer counts. Anything looser would let a command claim that it is wrapped already.
 */
export function stripExactSafeChainPrefix(
  command: string,
  info: SafeChainInstallInfo,
  shell: ShellFlavor,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const rest = command.replace(REMOVES_FUNCTIONS[shell], "");
  const setsPath = pathStatement(info, shell, platform);
  return rest.startsWith(setsPath) ? rest.slice(setsPath.length) : null;
}
