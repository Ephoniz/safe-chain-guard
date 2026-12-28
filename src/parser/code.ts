/** Reads code in other languages, as far as needed to see installs and changed files. */
import { MANAGER_NAMES } from "./names.ts";

const ENDS_WITH_MANAGER = new RegExp(String.raw`(?:^|[^\w-])(?:${MANAGER_NAMES})$`, "i");
const STARTS_WITH_INSTALL =
  /^(?:install|i|add|ci|exec|x|dlx|update|upgrade|download|sync|create|run)(?![\w-])/i;

/** `npm install` inside source code, also as `'npm', ['--silent', 'install'`. */
export function codeRunsInstall(code: string): boolean {
  let afterManager = false;
  for (const word of code.split(/["'\s,[\](]+/)) {
    if (afterManager && STARTS_WITH_INSTALL.test(word)) return true;
    const isOption: boolean = afterManager && word.startsWith("-");
    afterManager = isOption || ENDS_WITH_MANAGER.test(word);
  }
  return false;
}

const FILE_CHANGES = [
  // `f.write(`, `os.remove(`, `fs.rmSync(`, but not `d.copy(` and `list.append(`
  /(?<!std(?:out|err)\.)\b(?:write|unlink|rename|remove|rm|append\w|truncate|delete|copy\w)\w*\s*\(/i,
  /\b(?:unlink|rename|rm|mv|cp|tee)\s/, // `os.system("rm x")`
  /,\s*(?:mode\s*=\s*)?["'](?:[wax]b?\+?|r\+)["']/, // `open(f, 'w')`
];

export function codeChangesFiles(code: string): boolean {
  return FILE_CHANGES.some((change) => change.test(code));
}

/** `join(home, '.codex', 'hooks.json')` and `home / '.codex' / 'hooks.json'` as `'.codex/hooks.json'` */
export function joinPaths(code: string): string {
  return code.replace(/["'`]\s*[,+/]\s*["'`]/g, "/");
}

/** The files in `print > "file"`. Undefined for a name that comes from a variable: `print > f`. */
export function filesWrittenByAwk(code: string): Array<string | undefined> {
  const strings: string[] = [];
  // With only a number between the quotes, every `>` that is left is an operator
  const numbered = code.replace(
    /"((?:[^"\\]|\\[\s\S])*)"/g,
    (_string, text: string) => `"${strings.push(text) - 1}"`,
  );
  return numbered.split(/[;}\n]/).flatMap((statement) => {
    // Before `print`, `$1 > 3` compares
    const [, target] = /^print[^>]*>>?\s*(.*)$/s.exec(statement.replace(/^.*?(?=\bprint)/s, "")) ?? [];
    return target === undefined ? [] : [strings[Number(/^"(\d+)"/.exec(target)?.[1] ?? -1)]];
  });
}

/** The files after `w` in a sed script: `w log`, `s/a/b/w log`. Any `w` counts, the rest is a file name. */
export function filesWrittenBySed(script: string): string[] {
  return script
    .split("\n")
    .flatMap((line) => [...line.matchAll(/w/gi)].map(({ index }) => line.slice(index + 1).trim()))
    .filter(Boolean);
}
