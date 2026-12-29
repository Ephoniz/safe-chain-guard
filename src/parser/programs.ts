/**
 * The programs the parser knows, by what follows from being in the list. A program that is in none of
 * them is searched for an install, and may not name a protected file.
 *
 * | List                 | What it means for the arguments                                                |
 * | -------------------- | ------------------------------------------------------------------------------ |
 * | `NOT_SEARCHED`       | Only text: `git commit -m "npm install"` is no install                         |
 * | `MAY_NAME_PROTECTED` | They may name a protected file, unless `writing-forms.ts` says that it changes |
 * | `CHANGE_FILES`       | The files they name are changed: also the guard's own, and in `timeout 5 rm x` |
 * | `CHANGE_FOLDERS`     | A folder with something protected in it counts too: `rm -r ~`                  |
 *
 * A program can be in several lists. The ones that start another program are in `launchers.ts`.
 */
import type { Dialect } from "../lexer.ts";

export const set = (words: string): ReadonlySet<string> => new Set(words.split(/\s+/).filter(Boolean));

export const POSIX_SHELLS = set("sh bash zsh dash ash ksh mksh fish busybox");
export const POWERSHELLS = set("powershell pwsh");
export const SHELLS: ReadonlySet<string> = new Set([...POSIX_SHELLS, ...POWERSHELLS, "cmd"]);

/** They run their arguments as command text, in the current shell. */
export const EVALUATORS = set("eval iex invoke-expression");

/** They can run a script given as text: `node -e`, `perl -e`. Python has rules of its own. */
export const INTERPRETERS = set("node nodejs deno perl ruby php lua osascript");

/** Words of the shell language that stand before a program without changing it. */
export const KEYWORDS: Record<Dialect, ReadonlySet<string>> = {
  bash: set("! if then elif else fi do done while until time"),
  powershell: set("else do try catch finally return begin process end trap ."),
  cmd: set("do else call"),
};

/** `export A=1`: they set the variables named in their arguments. */
export const VARIABLE_SETTERS = set("export declare typeset readonly local set setx env");
/** `Set-Item env:A 1`: the same through a PowerShell drive. */
export const ITEM_SETTERS = set("set-item si new-item ni set-variable sv");

/** Directory changes allowed next to an install. */
export const NAVIGATION = set("cd chdir set-location sl pushd push-location");

/** Filters that take one pattern to look for. */
export const PATTERN_FILTERS = set("grep select-string sls findstr");
/** They only read, so they may follow an install after a `|`. */
export const OUTPUT_FILTERS: ReadonlySet<string> = new Set([
  ...PATTERN_FILTERS,
  ...set("tail head cat select-object select out-string measure-object wc more out-null"),
]);
/** They may too, but they save the output in a file, like `> log.txt`. */
export const OUTPUT_SAVERS = set("tee tee-object out-file");

/** They print, search or compare. What `sed -i`, `git checkout` and others change is in `writing-forms.ts`. */
const READERS = set(`
  echo printf cat bat head tail less more man tldr type nl tac cut strings od hexdump grep egrep fgrep
  findstr rg ag ack jq yq sed awk gawk sort comm diff cmp wc ls ll dir tree stat file du df basename
  dirname readlink realpath which where where.exe hash test [ [[ md5sum sha1sum sha256sum shasum cksum
  write-host write-output write-verbose write-error write-warning write-information throw notify-send say
  logger get-content gc get-childitem gci get-item gi get-itemproperty get-filehash get-acl get-command
  gcm get-help select-string sls select-object measure-object compare-object convertfrom-json join-path
  split-path format-hex test-path resolve-path git gh docker podman code
`);

/** Also programs that install something else, or that work on another machine. */
export const NOT_SEARCHED: ReadonlySet<string> = new Set([
  ...READERS,
  ...set(`
  glab hub touch mkdir set-content add-content new-item ni open kubectl ssh docker-compose brew apt apt-get
  dnf yum pacman apk choco winget scoop nix
`),
]);

/** Also words of the shell itself. */
export const MAY_NAME_PROTECTED: ReadonlySet<string> = new Set([
  ...READERS,
  ...set(`
  export declare typeset local readonly set source . cd chdir pushd popd set-location sl push-location
  pop-location if for while return find safe-chain
`),
]);

/** Programs that move or rename files. */
export const MOVERS = set("mv move move-item mi ren rename-item rni");

const REMOVERS = set(`
  rm rmdir del erase rd remove-item ri chmod chown chgrp icacls cacls attrib takeown unlink shred
  clear-content clc rsync robocopy
`);
/** Programs that delete, move or take over whole folders. */
export const CHANGE_FOLDERS: ReadonlySet<string> = new Set([...MOVERS, ...REMOVERS]);

const FILE_WRITERS = set(`
  cp copy copy-item cpi xcopy install ln link tee dd truncate touch sed perl set-content sc add-content
  ac out-file new-item ni set-item si curl wget invoke-webrequest iwr tar unzip patch
`);
/** Programs that change the files named in their arguments. */
export const CHANGE_FILES: ReadonlySet<string> = new Set([...CHANGE_FOLDERS, ...FILE_WRITERS]);

/** Programs that leave their first arguments as they are and write only the last one. */
export const PLAIN_COPIERS = set("cp copy copy-item cpi");

/** Programs that put a file in a folder under the name it already has. */
export const FILE_PLACERS = set("cp copy copy-item cpi xcopy install ln new-item ni");
/** Programs that fill a folder with files that the command line does not name. */
export const EXTRACTORS = set("tar bsdtar unzip 7z expand-archive");
