/** Variables set by the command. They can change where an install goes, or hide what a word means. */
import { isUnsafeInstallVariable } from "../tools.ts";
import { mentionsPackageManager } from "./names.ts";
import { type Assignment, type ProgramCall, parseAssignment } from "./program-call.ts";
import { ITEM_SETTERS, VARIABLE_SETTERS } from "./programs.ts";
import type { WorkBudget } from "./work-budget.ts";

/** `$f`, `$env:F`, `$f.FullName`, `${f}`, `%f%`. For `${f%.bak}` too, although that changes the value. */
const REFERENCE = /\$\{(?:env:)?(\w+)[^{}]*\}|\$(?:env:)?(\w+)(?:\.(?:FullName|Path)\b)?|%(\w+)%/gi;
/** A value can use another variable: `d=~/.codex; f=$d/hooks.json`. */
const MAX_VARIABLES_IN_VARIABLES = 3;

export class Variables {
  /** The first one that changes the registry, the proxy or what is loaded into an install. */
  firstUnsafe: string | null = null;
  changesPath = false;
  /** One of them holds the name of a package manager: `p=npm`. */
  holdsManager = false;

  /** Every value that a variable got, by its name in lower case. */
  private readonly values = new Map<string, Set<string>>();
  /** The variable of `$f in @` or `$f = "a",`: its list goes on in the next segment, `("a", "b")`. */
  private waiting: string[] = [];
  /** The variable whose list is being read. Each line of the list can be a segment of its own. */
  private filling: string[] = [];
  /** The words of the last segment. */
  private wordsBefore: string[] = [];
  private readonly budget: WorkBudget;

  constructor(budget: WorkBudget) {
    this.budget = budget;
  }

  note(call: ProgramCall): void {
    const assignments = findAssignments(call);
    for (const { name, value } of assignments) {
      const variable = name.replace(/^env:/i, "");
      if (variable.toUpperCase() === "PATH") this.changesPath = true;
      else if (this.firstUnsafe === null && isUnsafeInstallVariable(variable, value))
        this.firstUnsafe = variable;
    }
    // Thousands of variables can share one long value: read it once
    const values = new Set(assignments.map((assignment) => assignment.value));
    this.holdsManager ||= [...values].some(mentionsPackageManager);
    for (const { name, value } of inBash(call)) this.add([name], [value]);
    this.noteList(call);
  }

  /** The same, word by word, and with loops: in `$f = Get-Item x` and `for f in x y`, f can be x. */
  private noteList(call: ProgramCall): void {
    const { names, words } = findList(call);
    const { precedingOperator, words: written } = call.segment;
    const isText = /^["']/.test(written[0]?.raw ?? "");
    if (precedingOperator === "(" || (isText && this.waiting.length > 0)) this.filling = this.waiting;
    else if (!isText) this.filling = [];
    const awaited = this.filling;
    if (names.length + awaited.length > 0) this.holdsManager ||= words.some(mentionsPackageManager);
    // `$npm = (Get-Command npm).Source` is no list: the variable gets something else
    const isOnlyList = words.slice(0, -1).every((word) => word.endsWith(","));
    this.waiting = /^@?$|,$/.test(words.at(-1) ?? "") ? names : [];
    this.add(isOnlyList ? [...names, ...awaited] : names, words);
    // `Get-Item x | ForEach-Object { Remove-Item $_ }`
    if (call.dialect === "powershell" && precedingOperator === "|") this.add(["_"], this.wordsBefore);
    this.wordsBefore = written.map((word) => word.text);
  }

  private add(names: string[], words: string[]): void {
    if (names.length === 0) return;
    // The `@` of `@("a", "b")` is no value
    const values = words.flatMap((word) => [word, ...word.split(",")]).filter((word) => !/^@?$/.test(word));
    // `$a = $b = $c = x y z` gives every word to every variable
    this.budget.spend((names.length * values.length) / 50);
    for (const name of names) {
      const key = name.replace(/^env:/i, "").toLowerCase();
      const known = this.values.get(key) ?? new Set();
      for (const value of values) known.add(value);
      this.values.set(key, known);
    }
  }

  /** The values of `$x`, when all of them are plain text or such a variable. Empty when one is uncertain. */
  valuesOf(text: string, depth = 0): string[] {
    const [, name = ""] = /^\$\{?(\w+)\}?$/.exec(text) ?? [];
    const values = [...(this.values.get(name.toLowerCase()) ?? [])];
    if (depth > MAX_VARIABLES_IN_VARIABLES) return [];
    this.budget.spend(values.length / 50);
    const plain = values.map((value) => (/[$`%(]/.test(value) ? this.valuesOf(value, depth + 1) : [value]));
    return plain.some((found) => found.length === 0) ? [] : plain.flat();
  }

  /** What a word can mean with its variables filled in. Empty when none of them is known. */
  expand(text: string): string[] {
    const found: string[] = [];
    let latest = [text];
    for (let round = 0; round < MAX_VARIABLES_IN_VARIABLES && latest.length > 0; round++) {
      latest = latest.flatMap((each) => this.fillIn(each));
      found.push(...latest);
    }
    return found;
  }

  private fillIn(text: string): string[] {
    let results = [""];
    let end = 0;
    for (const match of text.matchAll(REFERENCE)) {
      const [reference, inBraces, plain, inCmd] = match;
      const values = [...(this.values.get((inBraces ?? plain ?? inCmd ?? "").toLowerCase()) ?? [])];
      if (values.length === 0) continue;
      this.budget.spend(results.length * values.length * (1 + text.length / 1000));
      const before = text.slice(end, match.index);
      end = match.index + reference.length;
      results = results.flatMap((result) => values.map((value) => result + before + value));
    }
    return end === 0 ? [] : results.map((result) => result + text.slice(end));
  }
}

/** `A=1`, `export A=1`, `$x = 1`, `Set-Item env:A 1` */
function findAssignments(call: ProgramCall): Assignment[] {
  const { segment, argTexts } = call;
  // PowerShell: `$x = ...`
  const assigned = segment.raw.replace(/^[^=]*=/, "");
  const found = [...segment.assigns.map((name) => ({ name, value: assigned })), ...inBash(call)];
  if (ITEM_SETTERS.has(call.name) || /^\[(?:System\.)?Environment\]/i.test(call.program?.text ?? "")) {
    const value = argTexts.join(" ");
    found.push(...argTexts.filter((arg) => /^env:/i.test(arg)).map((arg) => ({ name: arg, value })));
  }
  return found;
}

function inBash({ env, name, argTexts }: ProgramCall): Assignment[] {
  const setters = VARIABLE_SETTERS.has(name) ? argTexts.map(parseAssignment) : [];
  return [...env, ...setters.filter((assignment) => assignment !== null)];
}

/** The variables that can be any of these words. */
function findList({ segment, name, program, argTexts }: ProgramCall): { names: string[]; words: string[] } {
  if (name === "for") return { names: [argTexts[0] ?? ""], words: argTexts.slice(2) };
  // `foreach ($f in x, y)`: the lexer gives the part in parentheses as a call of `$f`
  if (/^in$/i.test(argTexts[0] ?? "")) {
    return { names: [program?.text.slice(1) ?? ""], words: argTexts.slice(1) };
  }
  return { names: [...new Set(segment.assigns)], words: segment.words.map((word) => word.text) };
}
