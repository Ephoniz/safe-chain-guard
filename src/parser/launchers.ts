/**
 * Programs that start another program, and what the parser knows about each of them. A new one is one
 * line here. `sudo`, `command`, `corepack` and `safe-chain` need code of their own: see `program-call.ts`.
 */
interface Launcher {
  /** Where its own words end and the program begins. Unknown when there is any other option. */
  options?: KnownOptions;
  /** It changes nothing for the program: `nice -n 5 npm ci` is read as `npm ci`. */
  isTransparent?: true;
  /** One of the words after it is the program: in `exec $p install x`, `$p` can be a package manager. */
  runsWords?: true;
  /** One word can be a whole command: `watch 'npm install x'`. */
  runsText?: true;
  /** The arguments come from somewhere else, so the name alone is refused: `xargs npm`, `alias x=npm`. */
  hidesArguments?: true;
  /** It gives a program another name. */
  makesAlias?: true;
  /** The names of files come from the pipe. */
  readsFileNames?: true;
  /** It starts a program only after one of these words. */
  startsAfter?: RegExp;
}

export interface KnownOptions {
  flags?: RegExp;
  withValue?: RegExp;
  /** A word of its own before the program: the `5` in `timeout 5 npm ci`. */
  operand?: RegExp;
}

const NICE: KnownOptions = { flags: /^(?:-\d+|-n\d+|--adjustment=\d+)$/, withValue: /^-n$/ };

const TIMEOUT: KnownOptions = {
  flags: /^(?:-v|--verbose|--foreground|--preserve-status|--signal=\w+|--kill-after=[\d.]+[smhd]?)$/,
  withValue: /^(?:-[sk]|--signal|--kill-after)$/,
  operand: /^[\d.]+[smhd]?$/,
};

const XARGS: KnownOptions = {
  flags: /^(?:-[0rtx]+|-[adEILnPs].+|--null|--no-run-if-empty|--verbose)$/,
  withValue: /^-[adEILnPs]$/,
};

const LAUNCHERS = new Map<string, Launcher>([
  ["env", { isTransparent: true, options: {} }],
  ["nohup", { isTransparent: true, options: {} }],
  ["time", { isTransparent: true, options: { flags: /^-p$/ } }],
  ["nice", { isTransparent: true, options: NICE }],
  ["ionice", { isTransparent: true, options: { flags: /^(?:-t|-[cn]\d)$/, withValue: /^-[cn]$/ } }],
  ["stdbuf", { isTransparent: true, options: { flags: /^-[ioe](?:L|0|\d+[KMG]?)$/ } }],
  ["timeout", { isTransparent: true, options: TIMEOUT, runsWords: true }],

  ["exec", { runsWords: true }],
  ["builtin", { runsWords: true }],
  ["coproc", { runsWords: true }],
  ["setsid", { runsWords: true }],
  ["chroot", { runsWords: true }],
  ["unshare", { runsWords: true }],
  ["systemd-run", { runsWords: true }],
  ["caffeinate", { runsWords: true }],
  ["flock", { runsWords: true, runsText: true }],
  ["xargs", { options: XARGS, runsWords: true, hidesArguments: true, readsFileNames: true }],
  ["parallel", { runsWords: true, runsText: true, hidesArguments: true, readsFileNames: true }],

  ["tmux", { runsText: true }],
  ["screen", { runsText: true }],
  ["concurrently", { runsText: true }],
  ["watch", { runsText: true, hidesArguments: true }],
  ["su", { runsText: true, hidesArguments: true }],
  ["script", { runsText: true, hidesArguments: true }],
  ["trap", { runsText: true, hidesArguments: true }],
  ["call", { hidesArguments: true }],
  // PowerShell, with their short names
  ["start-process", { runsWords: true, runsText: true, hidesArguments: true }],
  ["saps", { runsWords: true, runsText: true, hidesArguments: true }],
  ["start", { runsWords: true, runsText: true, hidesArguments: true }],
  ["invoke-command", { runsText: true, hidesArguments: true }],
  ["icm", { runsText: true, hidesArguments: true }],

  ["alias", { hidesArguments: true, makesAlias: true }],
  ["set-alias", { hidesArguments: true, makesAlias: true }],
  ["sal", { hidesArguments: true, makesAlias: true }],
  ["new-alias", { hidesArguments: true, makesAlias: true }],
  ["nal", { hidesArguments: true, makesAlias: true }],

  ["git", { startsAfter: /^(?:foreach$|run$|-x$|--exec(?:=|$))/ }],
  ["nix", { startsAfter: /^(?:-c|--command|--run)$/ }],
]);

/** Empty for a program that is no launcher. */
export const launcher = (name: string): Launcher => LAUNCHERS.get(name) ?? {};
