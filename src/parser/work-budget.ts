/** Thrown when the command asks for more work than any ordinary one does. */
export class TooMuchWork extends Error {}

/**
 * How much of a command can be checked before the agent's timeout, after which some agents just run it.
 * This counts steps instead of time, so that the answer is the same on every machine. A step is about
 * what it takes to look up one folder on disk (10 to 20 microseconds). `rm` with 5,000 files takes half
 * of the budget.
 */
const MAX_STEPS = 80_000;

export class WorkBudget {
  private left = MAX_STEPS;

  spend(steps: number): void {
    this.left -= steps;
    if (this.left < 0) throw new TooMuchWork();
  }

  /** To split a script into words. What is between braces can be read again for each level: `${a:-${b}}`. */
  spendOnReading(script: string): void {
    let depth = 0;
    let end = 0;
    let characters = 0;
    for (const { 0: brace, index } of script.matchAll(/[{}]/g)) {
      characters += (index - end) * (1 + depth);
      depth = Math.max(0, depth + (brace === "{" ? 1 : -1));
      end = index;
    }
    this.spend((characters + (script.length - end) * (1 + depth)) / 30);
  }

  /** To find the subcommand of a package manager. After an unknown option, the rest is read again. */
  spendOnSubcommand(words: number): void {
    this.spend(words ** 2 / 20_000);
  }
}
