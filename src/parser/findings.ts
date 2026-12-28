/** Collects what is found while the command is read, in the order in which it is found. */
import type { CommandAnalysis, PackageInvocation, ParsedSegment } from "../types.ts";

/** Part of the command as a message shows it. Commands can be very long. */
export function quote(text: string): string {
  return text.length > 200 ? `'${text.slice(0, 200)}...'` : `'${text}'`;
}

/**
 * What a program means for the installs in the same command:
 * - `plain`: an install that Safe Chain checks in full, or something that changes nothing, such as `cd app`.
 * - `unusual`: may be there too, but it is more than a plain install.
 * - `other`: may do anything, so the installs next to it are not rewritten.
 */
export type Verdict = "plain" | "unusual" | "other";

export class Findings {
  readonly segments: ParsedSegment[] = [];
  readonly invocations: PackageInvocation[] = [];
  readonly tampering: string[] = [];
  readonly evasions: string[] = [];
  readonly warnings: string[] = [];
  opensInteractiveShell = false;
  private readonly verdicts = new Set<Verdict>();

  /** Something runs that cannot be checked, or that must not run. */
  refuse(reason: string): "other" {
    this.evasions.push(reason);
    return "other";
  }

  addVerdict(verdict: Verdict): void {
    this.verdicts.add(verdict);
  }

  toAnalysis(): CommandAnalysis {
    const isRefused = this.evasions.length > 0 || this.tampering.length > 0;
    const installs = this.invocations.length > 0 && !isRefused;
    // Without any verdict nothing is known, and then it is not alone
    const installsAlone = installs && this.verdicts.size > 0 && !this.verdicts.has("other");
    return {
      segments: this.segments,
      invocations: this.invocations,
      tamperingReasons: this.tampering,
      evasionReasons: this.evasions,
      warnings: this.warnings,
      installsAlone,
      isPlainInstall: installsAlone && !this.verdicts.has("unusual"),
      opensInteractiveShell: this.opensInteractiveShell,
    };
  }
}
