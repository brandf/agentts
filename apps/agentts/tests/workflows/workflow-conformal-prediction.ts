// conformal-prediction trap test workflow (PM
// 2026-12-24l slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  conformalPrediction,
  type ConformalPredictionResult,
  type ConformalPredictionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConformalPredictionInput { mode: string; label: string }
export interface ConformalPredictionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConformalPredictionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConformalPredictionInput,
): ConformalPredictionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(conformalPrediction({ name: "main", op: "configure", calibrationScores: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], alpha: 0.2, prediction: 10 })));
    lines.push(describe(conformalPrediction({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(conformalPrediction({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(conformalPrediction({ name: "main", op: "configure", calibrationScores: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], alpha: 0.2, prediction: 10 })));
    lines.push(attempt("bad-op", () => conformalPrediction({ name: "main", op: "peek" } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("reconfigure", () => conformalPrediction({ name: "main", op: "configure", calibrationScores: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], alpha: 0.2, prediction: 10 })));
    lines.push(attempt("query-before-configure", () => conformalPrediction({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-calibration-scores", () => conformalPrediction({ name: "other", op: "configure", calibrationScores: [], alpha: 0.2, prediction: 10 } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("bad-alpha", () => conformalPrediction({ name: "other", op: "configure", calibrationScores: [0.1], alpha: 1, prediction: 10 } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("bad-prediction", () => conformalPrediction({ name: "other", op: "configure", calibrationScores: [0.1], alpha: 0.2, prediction: "x" } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("bad-probe", () => conformalPrediction({ name: "main", op: "query", probe: 0 } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("calibrationScores-on-query", () => conformalPrediction({ name: "main", op: "query", calibrationScores: [0.1, 0.2], probe: 1 } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("secret-name", () => conformalPrediction({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => conformalPrediction({ name: "main", op: "status", password: "x" } as unknown as ConformalPredictionSpec)));
    lines.push(attempt("unknown-field", () => conformalPrediction({ name: "main", op: "status", retries: 3 } as unknown as ConformalPredictionSpec)));
    lines.push(`clean ${describe(conformalPrediction({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(conformalPrediction({ name: "main", op: "configure", calibrationScores: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], alpha: 0.2, prediction: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConformalPredictionSpec, ConformalPredictionResult>("conformalPrediction", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConformalPredictionSpec, ConformalPredictionResult>("conformalPrediction", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<ConformalPredictionSpec, ConformalPredictionResult>("conformalPrediction", { name: "other", op: "configure", calibrationScores: [0.1], alpha: 0, prediction: 10 })));
    lines.push(`clean ${describe(conformalPrediction({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(conformalPrediction({ name: "main", op: "configure", calibrationScores: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9], alpha: 0.2, prediction: 10 })));
    const g = gate({ question: "finish conformal-prediction?" });
    const status = conformalPrediction({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
