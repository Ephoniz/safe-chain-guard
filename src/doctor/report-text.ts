import type { DoctorCheckResult, DoctorReport } from "../types.ts";

export interface FormatDoctorOptions {
  color?: boolean;
}

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
} as const;

const BADGES: Record<DoctorCheckResult["status"], { color: string; text: string }> = {
  pass: { color: ANSI.green, text: "[PASS]" },
  warn: { color: ANSI.yellow, text: "[WARN]" },
  fail: { color: ANSI.red, text: "[FAIL]" },
};

const HEALTHY = "Overall: Safe Chain binary + shims are ready for safe-chain-guard hybrid enforcement.";
const UNHEALTHY =
  "Overall: Action required — resolve FAIL checks above (guard fails closed on missing/broken setup).";

function terminalWantsColor(): boolean {
  if ("NO_COLOR" in process.env) return false;
  if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== "0") return true;
  return Boolean(process.stdout.isTTY);
}

export function formatDoctorReport(report: DoctorReport, options: FormatDoctorOptions = {}): string {
  const useColor = options.color ?? terminalWantsColor();
  const paint = (code: string, text: string): string => (useColor ? `${code}${text}${ANSI.reset}` : text);

  const lines = [
    paint(`${ANSI.bold}${ANSI.cyan}`, `safe-chain-guard doctor (${report.platform})`),
    paint(ANSI.dim, "=".repeat(48)),
  ];
  for (const { name, status, summary, detail, remediation } of report.checks) {
    const badge = paint(`${ANSI.bold}${BADGES[status].color}`, BADGES[status].text);
    lines.push(`${badge} ${paint(ANSI.bold, name)}: ${summary}`);
    if (detail) lines.push(`       ${paint(ANSI.dim, `Detail: ${detail}`)}`);
    if (remediation) lines.push(`       ${paint(ANSI.cyan, "Fix:")}    ${remediation}`);
  }
  lines.push("", report.healthy ? paint(ANSI.green, HEALTHY) : paint(ANSI.red, UNHEALTHY));
  return lines.join("\n");
}
