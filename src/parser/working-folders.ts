/** Where the command is when it uses a relative path. */
import path from "node:path";
import type { Dialect, Segment } from "../lexer.ts";
import type { WorkBudget } from "./work-budget.ts";

export class WorkingFolders {
  /** The folders in which the current program may run. Nearly always one. */
  current: readonly string[];
  /** Every folder so far. A `cd` can fail, and then the rest runs in an earlier one. */
  private entered: readonly string[];
  private last: string;
  private leaveSubshell: (() => void) | null = null;
  private readonly start: string;
  private readonly homeDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly budget: WorkBudget;

  constructor(start: string, homeDir: string, platform: NodeJS.Platform, budget: WorkBudget) {
    this.current = [start];
    this.entered = [start];
    this.last = start;
    this.start = start;
    this.homeDir = homeDir;
    this.platform = platform;
    this.budget = budget;
  }

  /** `parentheses`: the ones before the segment. Each pair is a subshell, and its `cd` ends with it. */
  startSegment(operator: string, parentheses = ""): void {
    for (const parenthesis of parentheses) {
      if (parenthesis === "(") this.leaveSubshell = this.enterSubshell();
      else this.leaveSubshell?.();
    }
    // In `cd a && b`, b runs only if cd worked. After any other operator nobody knows
    if (operator !== "&&") this.current = this.entered;
  }

  /** Nearly always one target. `isCertain`: the `cd` runs, in this shell. It may still fail. */
  enter(targets: string[], isCertain: boolean): void {
    const next = targets.flatMap((target) => {
      this.budget.spend(this.entered.length / 10 + target.length / 100);
      return [this.resolve(this.last, target), this.resolve(this.start, target)];
    });
    this.last = next[0] ?? this.start;
    this.entered = [...new Set([...this.entered, ...next])];
    this.current = isCertain ? [...new Set(next)] : this.entered;
  }

  /** `cd -`, `popd` */
  goBack(): void {
    this.current = this.entered;
  }

  /** The returned function ends the subshell: everything is as it was before. */
  enterSubshell(): () => void {
    const { current, entered, last, leaveSubshell } = this;
    this.leaveSubshell = null;
    return () => {
      this.leaveSubshell = leaveSubshell;
      this.current = current;
      this.entered = entered;
      this.last = last;
    };
  }

  private resolve(folder: string, target: string): string {
    const full = expandHome(target, this.homeDir);
    const isAbsolute = /^(?:[\\/]|[a-z]:|[$%`])/i.test(full);
    const joined = isAbsolute ? full : `${folder}/${full}`;
    // Forward slashes, because Git Bash writes `/c/x` for `C:\x`
    if (this.platform === "win32") return path.win32.normalize(joined).replaceAll("\\", "/");
    return path.posix.normalize(joined);
  }
}

export function expandHome(text: string, homeDir: string): string {
  const home = /^(?:~|\$\{?HOME\}?|\$\{?env:(?:USERPROFILE|HOME)\}?|%USERPROFILE%)(?=[\\/]|$)/i;
  return text.replace(home, () => homeDir);
}

/**
 * For every segment of a bash script, the parentheses just before it: `(cd a; b); c` runs c in the old
 * folder. Null when a parenthesis may be something else: in a comment, a heredoc, or `case x in a)`.
 */
export function findParentheses(script: string, dialect: Dialect, segments: Segment[]): string[] | null {
  if (dialect !== "bash" || !script.includes("(")) return segments.map(() => "");
  if (/#|<<|\bcase\b/.test(script)) return null;
  let end = 0;
  return segments.map(({ raw }) => {
    const start = script.indexOf(raw, end);
    const between = script.slice(end, start).replace(/[^()]/g, "");
    end = start + raw.length;
    return between;
  });
}
