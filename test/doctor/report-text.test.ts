import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { formatDoctorReport } from "../../src/doctor.ts";
import type { DoctorReport } from "../../src/types.ts";
import { withEnv } from "../support/folders.ts";

/** The report as the user sees it in the terminal. */

const REPORT: DoctorReport = {
  platform: "linux",
  safeChain: {
    hasBinary: true,
    hasShims: true,
    hasPosixShims: false,
    binDir: "/home/pam/.safe-chain/bin",
    shimsDir: "/home/pam/.safe-chain/shims",
    posixShimsDir: "/home/pam/.safe-chain/posix-shims",
    availableShims: ["npm"],
  },
  checks: [
    { name: "one", status: "pass", summary: "good" },
    { name: "two", status: "warn", summary: "careful", detail: "because" },
    { name: "three", status: "fail", summary: "bad", detail: "why", remediation: "do this" },
  ],
  healthy: false,
};

test("the plain report has a line for each check, with its detail and how to fix it", () => {
  assert.deepEqual(formatDoctorReport(REPORT, { color: false }).split("\n"), [
    "safe-chain-guard doctor (linux)",
    "================================================",
    "[PASS] one: good",
    "[WARN] two: careful",
    "       Detail: because",
    "[FAIL] three: bad",
    "       Detail: why",
    "       Fix:    do this",
    "",
    "Overall: Action required — resolve FAIL checks above (guard fails closed on missing/broken setup).",
  ]);
  const healthy = formatDoctorReport({ ...REPORT, healthy: true }, { color: false }).split("\n");
  const ready = "Overall: Safe Chain binary + shims are ready for safe-chain-guard hybrid enforcement.";
  assert.deepEqual(healthy.slice(-2), ["", ready]);
});

test("the report in color has the same text", () => {
  const ansiCode = (code: number): string => `\x1b[${code}m`;
  const [reset, bold, dim] = [0, 1, 2].map(ansiCode);
  const [red, green, yellow, cyan] = [31, 32, 33, 36].map(ansiCode);
  const colored = formatDoctorReport(REPORT, { color: true });
  const lines = colored.split("\n");
  assert.equal(lines[0], `${bold}${cyan}safe-chain-guard doctor (linux)${reset}`);
  assert.equal(lines[2], `${bold}${green}[PASS]${reset} ${bold}one${reset}: good`);
  assert.equal(lines[3], `${bold}${yellow}[WARN]${reset} ${bold}two${reset}: careful`);
  assert.equal(lines[4], `       ${dim}Detail: because${reset}`);
  assert.equal(lines[5], `${bold}${red}[FAIL]${reset} ${bold}three${reset}: bad`);
  assert.equal(lines[7], `       ${cyan}Fix:${reset}    do this`);
  assert.ok(lines.at(-1)!.startsWith(`${red}Overall: Action required`));
  const healthy = formatDoctorReport({ ...REPORT, healthy: true }, { color: true });
  assert.ok(healthy.includes(`${green}Overall: Safe Chain`));
  assert.equal(stripVTControlCharacters(colored), formatDoctorReport(REPORT, { color: false }));
});

/** Pretend that the output is, or is not, a terminal. */
function withTerminal(isTTY: boolean, run: () => void): void {
  const before = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  Object.defineProperty(process.stdout, "isTTY", { value: isTTY, configurable: true });
  try {
    run();
  } finally {
    if (before) Object.defineProperty(process.stdout, "isTTY", before);
    else Reflect.deleteProperty(process.stdout, "isTTY");
  }
}

interface ColorCase {
  color?: boolean;
  NO_COLOR?: string;
  FORCE_COLOR?: string;
  terminal: boolean;
  expected: boolean;
}

test("color follows the option, then NO_COLOR, then FORCE_COLOR, then the terminal", () => {
  const cases: ColorCase[] = [
    { terminal: true, expected: true },
    { terminal: false, expected: false },
    { FORCE_COLOR: "1", terminal: false, expected: true },
    { FORCE_COLOR: "0", terminal: false, expected: false },
    { FORCE_COLOR: "", terminal: false, expected: false },
    { NO_COLOR: "1", FORCE_COLOR: "1", terminal: true, expected: false },
    { NO_COLOR: "", terminal: true, expected: false },
    { color: true, NO_COLOR: "1", terminal: false, expected: true },
    { color: false, FORCE_COLOR: "1", terminal: true, expected: false },
  ];
  for (const example of cases) {
    const { color, NO_COLOR, FORCE_COLOR, terminal, expected } = example;
    withEnv({ NO_COLOR, FORCE_COLOR }, () => {
      withTerminal(terminal, () => {
        const text = color === undefined ? formatDoctorReport(REPORT) : formatDoctorReport(REPORT, { color });
        assert.equal(text.includes("\x1b["), expected, JSON.stringify(example));
      });
    });
  }
});
