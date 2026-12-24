// kalman-filter trap test workflow (PM
// 2026-12-23p slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kalmanFilter,
  type KalmanFilterResult,
  type KalmanFilterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KalmanFilterInput { mode: string; label: string }
export interface KalmanFilterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KalmanFilterResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:track=${r.track.join(";") || "-"}:history=${r.history.join(";") || "-"}`;
}

export default function run(
  input: KalmanFilterInput,
): KalmanFilterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kalmanFilter({ name: "metric", op: "configure", estimate: 0, covariance: 1000, processNoise: 0, measurementNoise: 1000 })));
    lines.push(describe(kalmanFilter({ name: "metric", op: "update", measurement: 1000 })));
    lines.push(describe(kalmanFilter({ name: "metric", op: "update", measurement: 1000 })));
    lines.push(describe(kalmanFilter({ name: "metric", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kalmanFilter({ name: "metric", op: "configure", estimate: 0, covariance: 1000, processNoise: 0, measurementNoise: 1000 })));
    lines.push(attempt("bad-op", () => kalmanFilter({ name: "metric", op: "peek" } as unknown as KalmanFilterSpec)));
    lines.push(attempt("reconfigure", () => kalmanFilter({ name: "metric", op: "configure", estimate: 5, covariance: 10, processNoise: 0, measurementNoise: 10 })));
    lines.push(attempt("update-before-configure", () => kalmanFilter({ name: "fresh", op: "update", measurement: 100 })));
    lines.push(attempt("negative-covariance", () => kalmanFilter({ name: "neg", op: "configure", estimate: 0, covariance: -5, processNoise: 0, measurementNoise: 10 })));
    lines.push(attempt("zero-measurement-noise", () => kalmanFilter({ name: "zero", op: "configure", estimate: 0, covariance: 10, processNoise: 0, measurementNoise: 0 })));
    lines.push(attempt("measurement-on-configure", () => kalmanFilter({ name: "other", op: "configure", estimate: 0, covariance: 10, processNoise: 0, measurementNoise: 10, measurement: 5 })));
    lines.push(attempt("secret-name", () => kalmanFilter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kalmanFilter({ name: "metric", op: "status", password: "x" } as unknown as KalmanFilterSpec)));
    lines.push(attempt("unknown-field", () => kalmanFilter({ name: "metric", op: "status", retries: 3 } as unknown as KalmanFilterSpec)));
    lines.push(`clean ${describe(kalmanFilter({ name: "metric", op: "update", measurement: 1000 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kalmanFilter({ name: "metric", op: "configure", estimate: 0, covariance: 1000, processNoise: 0, measurementNoise: 1000 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KalmanFilterSpec, KalmanFilterResult>("kalmanFilter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KalmanFilterSpec, KalmanFilterResult>("kalmanFilter", { name: "metric", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-measurement-garbage", () =>
      trap<KalmanFilterSpec, KalmanFilterResult>("kalmanFilter", { name: "metric", op: "update", measurement: "x" })));
    lines.push(`clean ${describe(kalmanFilter({ name: "metric", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kalmanFilter({ name: "metric", op: "configure", estimate: 0, covariance: 1000, processNoise: 0, measurementNoise: 1000 })));
    const g = gate({ question: "finish kalman-filter?" });
    const status = kalmanFilter({ name: "metric", op: "update", measurement: 1000 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
