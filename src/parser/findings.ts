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

  /** Only installs and directory changes so far. */
  private onlyInstalls = true;
  /** The same, but the output may be filtered or written to a file. */
  private onlyInstallsAndOutput = true;
  /** Nothing so far that a plain install would not have. */
  private isPlain = true;

  /** Something other than an install runs, or may run. */
  noteOtherProgram(): void {
    this.onlyInstalls = false;
    this.onlyInstallsAndOutput = false;
    this.isPlain = false;
  }

  /** Something that cannot be checked runs. */
  refuse(reason: string): void {
    this.evasions.push(reason);
    this.noteOtherProgram();
  }

  /** The output goes to a filter or a file. */
  noteOutputUse(): void {
    this.onlyInstalls = false;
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
      isPurePackageCommand: installs && this.onlyInstalls,
      isPureWithSafeOutputPipe: installs && this.onlyInstallsAndOutput,
      isSimpleInstall: installs && this.isPlain,
      opensInteractiveShell: this.opensInteractiveShell,
      depthExceeded: this.depthExceeded,
    };
  }
}
