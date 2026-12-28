/** Programs that only read, until an option, a subcommand or their code makes them write. */
import type { Word } from "../lexer.ts";
import { filesWrittenByAwk, filesWrittenBySed } from "./code.ts";
import { normalizeExecutableName } from "./names.ts";
import type { StartedCall } from "./program-call.ts";
import { MAY_NAME_PROTECTED, set } from "./programs.ts";

interface WritingForm {
  /** An option that makes it change all the files that it names. */
  inPlace?: RegExp;
  /** The value of one of these options is a file or folder that it writes. */
  output?: string[];
  /** The words that name what it writes, when that needs a closer look. */
  written?: (call: StartedCall) => Word[];
}

const AWK: WritingForm = { inPlace: /^-i$|^--include=?inplace/, written: writtenByAwk };
const SED_IN_PLACE = /^-[a-zA-Z]*i|^--in-place/;

const WRITING_FORMS = new Map<string, WritingForm>([
  ["awk", AWK],
  ["gawk", AWK],
  ["docker", { written: writtenByContainerCopy }],
  ["podman", { written: writtenByContainerCopy }],
  ["find", { inPlace: /^-delete$/, output: ["-fls", "-fprint", "-fprint0", "-fprintf"] }],
  ["git", { output: ["-o", "--output", "--directory"], written: writtenByGit }],
  ["sed", { inPlace: SED_IN_PLACE, written: writtenBySed }],
  ["sort", { output: ["-o", "--output"] }],
  ["tree", { output: ["-o"] }],
  ["yq", { inPlace: /^-[a-zA-Z]*i|^--in-?place/ }],
]);

/** `all`: every argument can be changed. Otherwise the ones that are. */
export function findWritten(call: StartedCall): Word[] | "all" {
  const { inPlace, output = [], written } = WRITING_FORMS.get(call.name) ?? {};
  if (inPlace && call.argTexts.some((arg) => inPlace.test(arg))) return "all";
  if (call.name === "find" && startsChanger(call)) return "all";
  return [...valuesOfOptions(call.args, output), ...(written?.(call) ?? [])];
}

/** `find -exec rm {} \;`, but not `find -exec grep x {} \;` */
function startsChanger(call: StartedCall): boolean {
  const commands: Word[][] = [];
  let command: Word[] | null = null;
  for (const arg of call.args) {
    if (/^-(?:exec|execdir|ok|okdir)$/.test(arg.text)) {
      command = [];
      commands.push(command);
    } else if (arg.text === ";" || arg.text === "+") command = null;
    else command?.push(arg);
  }
  return commands.some(([program, ...args]) => {
    if (!program) return false;
    const name = normalizeExecutableName(program.text);
    return changesFiles({ ...call, program, name, args, argTexts: args.map((arg) => arg.text) });
  });
}

function changesFiles(call: StartedCall): boolean {
  if (!MAY_NAME_PROTECTED.has(call.name)) return true;
  const written = findWritten(call);
  return written === "all" || written.length > 0;
}

/** The words after `-o` or `--output`, or attached to them: `-ofile`, `--output=file`, `--out=file`. */
function valuesOfOptions(args: Word[], names: string[]): Word[] {
  return args.flatMap((arg, at) => {
    const attached = names.map((name) => valueAfter(arg.text, name)).find((value) => value !== undefined);
    if (attached === undefined) return [];
    return attached === "" ? args.slice(at + 1, at + 2) : [{ ...arg, text: attached }];
  });
}

/** The value that is attached to the option. Empty when it is the next word. */
function valueAfter(text: string, name: string): string | undefined {
  if (name.startsWith("--")) {
    const [option = "", ...value] = text.split("=");
    return option.length > 3 && name.startsWith(option) ? value.join("=") : undefined;
  }
  if (name.length > 2) return text === name ? "" : undefined;
  // Short options can be joined: `-uo file`
  const [, value] = new RegExp(String.raw`^-[a-z\d]*?${name.charAt(1)}=?(.*)$`, "is").exec(text) ?? [];
  return value;
}

const isOption = ({ text }: Word): boolean => text.startsWith("-");
const named = (word: Word, texts: string[]): Word[] => texts.map((text) => ({ ...word, text }));

function writtenByAwk({ args }: StartedCall): Word[] {
  return args.flatMap((arg) => {
    const files = filesWrittenByAwk(arg.text);
    const known = files.filter((file) => file !== undefined);
    // `print > f` and `print > FILENAME`: the name is another argument
    return known.length < files.length ? args : named(arg, known);
  });
}

function writtenBySed({ args }: StartedCall): Word[] {
  return args.flatMap((arg) => named(arg, filesWrittenBySed(arg.text)));
}

/** `docker cp box:/file folder`, but not `docker cp file box:/folder` */
function writtenByContainerCopy({ args }: StartedCall): Word[] {
  const operands = args.filter((arg) => !isOption(arg));
  const target = operands.at(-1);
  const copies = operands.slice(0, 2).some(({ text }) => text === "cp");
  return copies && target && !/^[\w.-]{2,}:/.test(target.text) ? [target] : [];
}

/** They change the files, or fill the folders, that they name. `-C folder` stands before them. */
const GIT_CHANGERS = set("checkout restore rm mv clean clone worktree init");

function writtenByGit({ args }: StartedCall): Word[] {
  const at = args.findIndex(({ text }) => GIT_CHANGERS.has(text) || text === "config");
  const subcommand = args[at]?.text;
  if (subcommand === undefined) return [];
  if (subcommand === "config") return writtenByGitConfig(args.slice(at + 1));
  const operands = args.slice(at + 1).filter((arg) => !isOption(arg));
  // In `git clone x y` only y is written
  return [...args.slice(0, at), ...operands.slice(subcommand === "clone" ? 1 : 0)];
}

/** `git config -f file name value` writes, and `git config -f file name` reads. */
function writtenByGitConfig(args: Word[]): Word[] {
  const files = valuesOfOptions(args, ["-f", "--file"]);
  const operands = args.filter((arg) => !isOption(arg) && !files.includes(arg));
  const reads = args.some(({ text }) => /^(?:--get|--list|-l$|get$|list$)/.test(text));
  const isOneName =
    operands.length === 1 && !args.some(({ text }) => /^--\w+/.test(text) && !/^--file/.test(text));
  return reads || isOneName ? [] : files;
}
