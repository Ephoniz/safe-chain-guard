import type { CommandAnalysis, ShellFlavor } from "../types.ts";

/**
 * Python virtualenvs. Activating one puts its own `pip` first on PATH, before the shims, so the shims
 * have to be put there again after it.
 */

/** Plain characters only, so that nothing can hide in the part that is not wrapped. */
const PLAIN_PATH = String.raw`(?:[A-Za-z]:|\$HOME|\$\{HOME\}|\$env:USERPROFILE)?[\w.~\\/-]+`;
const quotable = (path: string): string => `(?:${path}|"${path}"|'${path}')`;
const scriptIn = (name: string): string =>
  quotable(String.raw`${PLAIN_PATH}[\\/](?:bin|Scripts)[\\/]${name}`);

const BASH_CD = String.raw`(?:cd[ \t]+${quotable(PLAIN_PATH)}\s*&&\s*)?`;
const BASH_ACTIVATE = String.raw`(?:source|\.)[ \t]+${scriptIn("activate")}[ \t]*(?:&&|;|\n)\s*`;

const POWERSHELL_CD = String.raw`(?:(?:cd|Set-Location)[ \t]+${quotable(PLAIN_PATH)}\s*;\s*)?`;
const POWERSHELL_SCRIPT = scriptIn(String.raw`Activate\.ps1`);
const POWERSHELL_ACTIVATE = String.raw`(?:[.&][ \t]+)?${POWERSHELL_SCRIPT}[ \t]*(?:;|\r?\n)\s*`;

/**
 * - `source .venv/bin/activate && ...`, `cd api && . venv/bin/activate && ...`
 * - `.venv\Scripts\Activate.ps1; ...`
 */
const ACTIVATION_AT_START: Record<ShellFlavor, RegExp> = {
  bash: new RegExp(String.raw`^\s*${BASH_CD}${BASH_ACTIVATE}`),
  powershell: new RegExp(String.raw`^\s*${POWERSHELL_CD}${POWERSHELL_ACTIVATE}`, "i"),
};

/** The part of a command that activates a virtualenv, with a `cd` before it if there is one. */
export function leadingActivation(command: string, shell: ShellFlavor): string | null {
  return ACTIVATION_AT_START[shell].exec(command)?.[0] ?? null;
}

export function activatesVirtualenv(analysis: CommandAnalysis): boolean {
  return analysis.segments.some(({ program, args }) =>
    [program, ...args].some((word) => /(?:^|[\\/])activate(?:\.(?:ps1|bat|fish|csh))?$/i.test(word)),
  );
}
