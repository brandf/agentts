// exponential-smoothing trap test workflow (PM
// 2026-12-23t slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  exponentialSmoothing,
  type ExponentialSmoothingResult,
  type ExponentialSmoothingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExponentialSmoothingInput { mode: string; label: string }
export interface ExponentialSmoothingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExponentialSmoothingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:observations=${r.observations.join(";") || "-"}:forecasts=${r.forecasts.join(";") || "-"}`;
}

export default function run(
  input: ExponentialSmoothingInput,
): ExponentialSmoothingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 10 })));
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 12 })));
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 14 })));
    lines.push(describe(exponentialSmoothing({ name: "load", op: "forecast", alpha: 0.5, horizon: 2 })));
    lines.push(describe(exponentialSmoothing({ name: "load", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 10 })));
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 12 })));
    lines.push(attempt("bad-op", () => exponentialSmoothing({ name: "load", op: "peek" } as unknown as ExponentialSmoothingSpec)));
    lines.push(attempt("forecast-empty", () => exponentialSmoothing({ name: "fresh", op: "forecast", alpha: 0.5, horizon: 1 })));
    lines.push(attempt("bad-alpha", () => exponentialSmoothing({ name: "load", op: "forecast", alpha: 1.5, horizon: 1 })));
    lines.push(attempt("bad-horizon", () => exponentialSmoothing({ name: "load", op: "forecast", alpha: 0.5, horizon: 0 })));
    lines.push(attempt("alpha-on-observe", () => exponentialSmoothing({ name: "load", op: "observe", value: 1, alpha: 0.5 })));
    lines.push(attempt("bad-value", () => exponentialSmoothing({ name: "load", op: "observe", value: "high" } as unknown as ExponentialSmoothingSpec)));
    lines.push(attempt("secret-name", () => exponentialSmoothing({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => exponentialSmoothing({ name: "load", op: "status", password: "x" } as unknown as ExponentialSmoothingSpec)));
    lines.push(attempt("unknown-field", () => exponentialSmoothing({ name: "load", op: "status", retries: 3 } as unknown as ExponentialSmoothingSpec)));
    lines.push(`clean ${describe(exponentialSmoothing({ name: "load", op: "forecast", alpha: 0.5, horizon: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExponentialSmoothingSpec, ExponentialSmoothingResult>("exponentialSmoothing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExponentialSmoothingSpec, ExponentialSmoothingResult>("exponentialSmoothing", { name: "load", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-value-garbage", () =>
      trap<ExponentialSmoothingSpec, ExponentialSmoothingResult>("exponentialSmoothing", { name: "load", op: "observe", value: "high" })));
    lines.push(`clean ${describe(exponentialSmoothing({ name: "load", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 10 })));
    lines.push(describe(exponentialSmoothing({ name: "load", op: "observe", value: 12 })));
    const g = gate({ question: "finish exponential-smoothing?" });
    const status = exponentialSmoothing({ name: "load", op: "forecast", alpha: 0.5, horizon: 1 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
