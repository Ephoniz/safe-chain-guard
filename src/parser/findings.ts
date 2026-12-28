/** Collects what is found while the command is read, in the order in which it is found. */
import type { CommandAnalysis, PackageInvocation, ParsedSegment } from "../types.ts";

/** Part of the command as a message shows it. Commands can be very long. */
export function quote(text: string): string {
  return text.length > 200 ? `'${text.slice(0, 200)}...'` : `'${text}'`;
}

export class Findings {
  readonly segments: ParsedSegment[] = [];
  readonly invocations: PackageInvocation[] = [];
  readonly tampering: string[] = [];
  readonly evasions: string[] = [];
  readonly warnings: string[] = [];
  opensInteractiveShell = false;
  depthExceeded = false;

  /** What runs next to the installs. `output`: only something that filters or stores their output. */
  private alongside: "nothing" | "output" | "programs" = "nothing";
  /** Nothing so far that a plain install would not have. */
  private isPlain = true;

  /** Something that cannot be checked runs, or something that must not run. */
  refuse(reason: string): void {
    this.evasions.push(reason);
    this.noteOtherProgram();
  }

  /** Something other than an install runs, or may run. */
  noteOtherProgram(): void {
    this.alongside = "programs";
    this.isPlain = false;
  }

  /** The output goes to a filter or a file. */
  noteOutputUse(): void {
    if (this.alongside === "nothing") this.alongside = "output";
  }

  /** Allowed, but not part of a plain install. */
  noteNotPlain(): void {
    this.isPlain = false;
  }

  toAnalysis(): CommandAnalysis {
    const installs = this.invocations.length > 0;
    return {
      segments: this.segments,
      invocations: this.invocations,
      tamperingReasons: this.tampering,
      evasionReasons: this.evasions,
      warnings: this.warnings,
      isPurePackageCommand: installs && this.alongside === "nothing",
      isPureWithSafeOutputPipe: installs && this.alongside !== "programs",
      isSimpleInstall: installs && this.isPlain,
      opensInteractiveShell: this.opensInteractiveShell,
      depthExceeded: this.depthExceeded,
    };
  }
}
