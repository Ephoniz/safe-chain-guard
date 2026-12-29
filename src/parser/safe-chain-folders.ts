/** Recognizes the programs that Safe Chain itself installed, by the folder they are in. */
import { hasPath, normalizeExecutableName, withoutTrailingSlashes } from "./names.ts";

export interface SafeChainFolders {
  homeDir: string;
  binDir?: string;
  shimsDir?: string;
  posixShimsDir?: string;
}

const DEFAULT_FOLDER = /^(?:[a-z]:\/|\/).*\/\.safe-chain\/(?:shims|posix-shims|bin)$/;

/** `safe-chain` by name, or by the full path of the real one. */
export function isSafeChainProgram(text: string, folders: SafeChainFolders): boolean {
  if (!hasPath(text)) return /^safe-chain(?:\.exe|\.cmd)?$/i.test(text);
  return normalizeExecutableName(text) === "safe-chain" && isDirectlyIn(text, [folders.binDir], folders);
}

/** The full path of a shim: Safe Chain's own `npm`, which checks what it installs. */
export function isShimPath(text: string, folders: SafeChainFolders): boolean {
  return isDirectlyIn(text, [folders.shimsDir, folders.posixShimsDir], folders);
}

function isDirectlyIn(file: string, dirs: Array<string | undefined>, { homeDir }: SafeChainFolders): boolean {
  const full = comparable(file.replace(/^~(?=[\\/])/, () => homeDir));
  if (/(?:^|\/)\.{1,2}(?:\/|$)/.test(full)) return false;
  const folder = full.slice(0, full.lastIndexOf("/"));
  const known = dirs.flatMap((dir) => (dir ? [comparable(dir)] : []));
  // Without a detected installation, accept the default layout only as an absolute path
  return known.length === 0 ? DEFAULT_FOLDER.test(folder) : known.includes(folder);
}

/** One spelling for `C:\X\`, `c:/x` and the `/c/x` of Git Bash. */
function comparable(file: string): string {
  const withDrive = file.replace(/\\/g, "/").replace(/^\/([a-z])\//i, "$1:/");
  return withoutTrailingSlashes(withDrive).toLowerCase();
}
