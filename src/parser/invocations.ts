/** Describes the package manager calls that fetch something, and whether they go around Safe Chain. */
import type { BypassKind, PackageInvocation } from "../types.ts";
import { baseName, hasPath } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
import { isShimPath, type SafeChainFolders } from "./safe-chain-folders.ts";

export interface Install {
  tool: string;
  subcommand: string;
  /** Arguments of the package manager itself: `install x` in `python -m pip install x`. */
  args: string[];
  /** The program that is looked up on PATH. */
  actualBinary: string;
  /** How messages name the program. */
  label: string;
  /** Written as `\npm`, which skips shell functions and aliases. */
  isEscaped: boolean;
  /** Written in the usual way, with every argument readable. */
  isPlain: boolean;
}

export function describeInstall(
  call: StartedCall,
  install: Install,
  folders: SafeChainFolders,
): PackageInvocation {
  const bypass = findBypass(call, install, folders);
  return {
    tool: install.tool,
    actualBinary: install.actualBinary,
    rawExecutable: call.program.text,
    subcommand: install.subcommand,
    segment: call.segment.raw,
    ...(bypass
      ? { isExplicitBypass: true, bypassKind: bypass.kind, bypassReason: bypass.reason }
      : { isExplicitBypass: false, bypassKind: undefined, bypassReason: undefined }),
  };
}

function findBypass(
  { program, segment, via }: StartedCall,
  install: Install,
  folders: SafeChainFolders,
): { kind: BypassKind; reason: string } | null {
  const isExactFile = hasPath(program.text) || /\.(ps1|cmd|exe|bat)$/i.test(program.text);
  if (isExactFile && !isShimPath(program.text, folders)) {
    const what = `Direct package manager path/extension '${install.label}'`;
    return {
      kind: "absolute_binary_path",
      reason: `${what} bypasses Safe Chain shims and shell wrappers.${virtualenvHint(program.text)}`,
    };
  }
  if (via.has("command") || install.isEscaped) {
    return {
      kind: "shell_alias_escape",
      reason: `Shell alias escape ('${segment.raw}') explicitly bypasses Safe Chain wrappers.`,
    };
  }
  return null;
}

/** A package manager started as a file by Python or Node, where no shim can see it. */
export function describeEntryPoint(call: StartedCall, tool: string, reason: string): PackageInvocation {
  return {
    tool,
    actualBinary: baseName(call.program.text),
    rawExecutable: call.program.text,
    subcommand: "install",
    segment: call.segment.raw,
    isExplicitBypass: true,
    bypassKind: "absolute_binary_path",
    bypassReason: reason,
  };
}

/** Point the agent at a form that keeps the virtualenv AND goes through Safe Chain. */
function virtualenvHint(executable: string): string {
  const [, folder, scripts] =
    /^(.+[\\/])(bin|scripts)[\\/](?:pip|python)[\d.]*(?:\.exe)?$/i.exec(executable) ?? [];
  if (folder === undefined || scripts === undefined) return "";
  const activate =
    scripts.toLowerCase() === "bin" ? `source ${folder}bin/activate && ` : `${folder}Scripts\\Activate.ps1; `;
  return ` For a virtualenv, activate it in the same command: '${activate}pip install <package>'.`;
}
