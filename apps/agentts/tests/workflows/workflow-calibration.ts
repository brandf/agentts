// Calibration trap test workflow (PM
// 2026-12-23j slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  calibration,
  type CalibrationResult,
  type CalibrationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CalibrationInput { mode: string; label: string }
export interface CalibrationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function fmt(v: number | null): string {
  return v === null ? "null" : v.toFixed(2);
}
function describe(r: CalibrationResult): string {
  return `${r.name}:${r.op}:${r.status}:records=${r.records}:brier=${r.brier === null ? "null" : r.brier.toFixed(4)}:accuracy=${fmt(r.accuracy)}:meanProbability=${fmt(r.meanProbability)}:baseRate=${fmt(r.baseRate)}`;
}

export default function run(
  input: CalibrationInput,
): CalibrationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.9, outcome: true })));
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.8, outcome: true })));
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.2, outcome: false })));
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.6, outcome: false })));
    lines.push(describe(calibration({ name: "model", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.9, outcome: true })));
    lines.push(attempt("bad-op", () => calibration(
      { name: "model", op: "peek" } as unknown as CalibrationSpec)));
    lines.push(attempt("prob-too-high", () => calibration({ name: "model", op: "record", probability: 1.5, outcome: true })));
    lines.push(attempt("prob-negative", () => calibration({ name: "model", op: "record", probability: -0.1, outcome: false })));
    lines.push(attempt("outcome-nonbool", () => calibration(
      { name: "model", op: "record", probability: 0.5, outcome: "yes" } as unknown as CalibrationSpec)));
    lines.push(attempt("probability-on-status", () => calibration({ name: "model", op: "status", probability: 0.5 })));
    lines.push(attempt("secret-name", () => calibration({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => calibration(
      { name: "model", op: "status", password: "x" } as unknown as CalibrationSpec)));
    lines.push(attempt("unknown-field", () => calibration(
      { name: "model", op: "status", retries: 3 } as unknown as CalibrationSpec)));
    lines.push(`clean ${describe(calibration({ name: "model", op: "record", probability: 0.2, outcome: false }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.9, outcome: true })));
    lines.push(attempt("direct-garbage", () =>
      trap<CalibrationSpec, CalibrationResult>("calibration", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CalibrationSpec, CalibrationResult>("calibration", { name: "model", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-prob-garbage", () =>
      trap<CalibrationSpec, CalibrationResult>("calibration", { name: "model", op: "record", probability: "high", outcome: true })));
    lines.push(`clean ${describe(calibration({ name: "model", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.9, outcome: true })));
    const g = gate({ question: "finish calibration?" });
    lines.push(describe(calibration({ name: "model", op: "record", probability: 0.2, outcome: false })));
    const status = calibration({ name: "model", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
