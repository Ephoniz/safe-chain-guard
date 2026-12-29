import type { SafeChainFolders } from "./safe-chain-folders.ts";
import type { Variables } from "./variables.ts";
import type { WorkBudget } from "./work-budget.ts";

/** What is known about the whole command while one part of it is read. */
export interface CommandFacts {
  folders: SafeChainFolders;
  /** Some part of the command names a package manager. */
  mentionsManager: boolean;
  /** Set by the parts before this one. */
  variables: Variables;
  budget: WorkBudget;
}
