/**
 * The programs the parser knows, by what follows from being in the list. A program that is in none of
 * them is searched for an install, and may not name a protected file.
 *
 * | List                 | What it means for the arguments                                                |
 * | -------------------- | ------------------------------------------------------------------------------ |
 * | `NOT_SEARCHED`       | Only text: `git commit -m "npm install"` is no install                         |
 * | `RUN_ARGUMENTS`      | One of them is the program: `timeout 5 $p install x` can be an install         |
 * | `NAME_IS_ENOUGH`     | The name of a package manager alone is refused: `xargs npm`, `alias x=npm`     |
 * | `MAY_NAME_PROTECTED` | They may name a protected file, unless `writing-forms.ts` says that it changes |
 * | `CHANGE_FILES`       | The files they name are changed: also the guard's own, and in `timeout 5 rm x` |
 * | `CHANGE_FOLDERS`     | A folder with something protected in it counts too: `rm -r ~`                  |
 *
 * A program can be in several lists. `env`, `nice` and other programs that only start the next one are
 * seen through: see `program-call.ts`.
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
  powershell: set("else do try catch finally return begin process end trap"),
  cmd: set("do else call"),
};

export const NAME_IS_ENOUGH = set(`
  xargs parallel start-process saps start invoke-command icm call su script find set-alias sal new-alias
  nal alias trap watch
`);
export const ALIAS_MAKERS = set("set-alias sal new-alias nal alias");

export const RUN_ARGUMENTS = set(
  "exec setsid coproc flock xargs parallel builtin timeout chroot unshare systemd-run caffeinate",
);

/** `export A=1`: they set the variables named in their arguments. */
export const VARIABLE_SETTERS = set("export declare typeset readonly local set setx env");
/** `Set-Item env:A 1`: the same through a PowerShell drive. */
export const ITEM_SETTERS = set("set-item si new-item ni set-variable sv");

/** Directory changes allowed next to an install. */
export const NAVIGATION = set("cd chdir set-location sl pushd push-location");

/** Read-only output filters allowed after `|` where a person confirms the command. */
export const OUTPUT_FILTERS = set(
  "tail head cat select-object select out-string measure-object wc more grep out-null",
);

/** Programs that print or search, that install something else, or that work on another machine. */
export const NOT_SEARCHED = set(`
  echo printf write-host write-output write-verbose grep egrep fgrep rg ag ack git gh glab hub cat bat
  head tail less more man tldr which where where.exe type get-command gcm hash test [ [[ jq yq ls dir ll
  tree stat file wc diff cmp touch mkdir select-string sls get-content gc get-childitem gci get-help
  docker podman kubectl ssh docker-compose brew apt apt-get dnf yum pacman apk choco winget scoop nix
  set-content add-content code open sed awk gawk
`);

export const MAY_NAME_PROTECTED = set(`
  cat bat head tail less more ls ll dir tree stat file wc diff cmp comm grep egrep fgrep rg ag ack jq yq
  md5sum sha1sum sha256sum shasum cksum realpath readlink basename dirname du df test [ [[ which where
  type echo printf export declare typeset local readonly set source . cd chdir pushd popd set-location sl
  push-location pop-location git gh code get-content gc type get-childitem gci get-item gi
  get-itemproperty test-path resolve-path select-string sls get-filehash get-acl write-host write-output
  format-hex docker podman if for while return compare-object convertfrom-json
  measure-object select-object find sed awk gawk sort safe-chain
`);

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
