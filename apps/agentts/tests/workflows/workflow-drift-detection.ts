// Drift-detection trap test workflow (PM
// 2026-12-23i slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  driftDetection,
  type DriftDetectionResult,
  type DriftDetectionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DriftDetectionInput { mode: string; label: string }
export interface DriftDetectionOut { value: string; lines: string[] }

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
function describe(r: DriftDetectionResult): string {
  return `${r.name}:${r.op}:${r.status}:baseMean=${fmt(r.baselineMean)}` +
    `:mean=${fmt(r.mean)}:shift=${fmt(r.shift)}` +
    `:threshold=${r.threshold}:samples=${r.samples}:checks=${r.checks}`;
}

export default function run(
  input: DriftDetectionInput,
): DriftDetectionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = driftDetection({ name: "scores", op: "baseline",
      samples: [10, 12, 11, 13, 9] });
    lines.push(describe(first));
    lines.push(describe(driftDetection({ name: "scores", op: "check",
      samples: [11, 12, 10] })));
    lines.push(describe(driftDetection({ name: "scores", op: "check",
      samples: [30, 32, 31] })));
    lines.push(describe(driftDetection({ name: "scores", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(driftDetection({ name: "scores", op: "baseline",
      samples: [10, 12, 11, 13, 9] })));
    lines.push(attempt("bad-op", () => driftDetection(
      { name: "scores", op: "peek" } as unknown as DriftDetectionSpec)));
    lines.push(attempt("check-before-baseline", () => driftDetection(
      { name: "ghost", op: "check", samples: [1, 2] })));
    lines.push(attempt("rebaseline-drift", () => driftDetection(
      { name: "scores", op: "baseline", samples: [20, 22] })));
    lines.push(attempt("empty-samples", () => driftDetection(
      { name: "scores", op: "check", samples: [] })));
    lines.push(attempt("non-numeric", () => driftDetection(
      { name: "scores", op: "check",
        samples: ["x"] } as unknown as DriftDetectionSpec)));
    lines.push(attempt("bad-threshold", () => driftDetection(
      { name: "scores", op: "check", samples: [11], threshold: 0 })));
    lines.push(attempt("secret-name", () => driftDetection(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => driftDetection(
      { name: "scores", op: "status",
        password: "x" } as unknown as DriftDetectionSpec)));
    lines.push(attempt("unknown-field", () => driftDetection(
      { name: "scores", op: "status",
        retries: 3 } as unknown as DriftDetectionSpec)));
    lines.push(attempt("samples-on-status", () => driftDetection(
      { name: "scores", op: "status", samples: [11] })));
    lines.push(`clean ${describe(driftDetection(
      { name: "scores", op: "check", samples: [11, 12, 10] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(driftDetection({ name: "scores", op: "baseline",
      samples: [10, 12, 11, 13, 9] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DriftDetectionSpec, DriftDetectionResult>("driftDetection", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DriftDetectionSpec, DriftDetectionResult>("driftDetection", {
        name: "scores", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-no-baseline", () =>
      trap<DriftDetectionSpec, DriftDetectionResult>("driftDetection", {
        name: "ghost", op: "check", samples: [1],
      })));
    lines.push(`clean ${describe(driftDetection(
      { name: "scores", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(driftDetection({ name: "scores", op: "baseline",
      samples: [10, 12, 11, 13, 9] })));
    const g = gate({ question: "finish drift-detection?" });
    lines.push(describe(driftDetection({ name: "scores", op: "check",
      samples: [30, 32, 31] })));
    const status = driftDetection({ name: "scores", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
