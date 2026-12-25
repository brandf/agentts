// quantile-regression trap test workflow (PM
// 2026-12-24s slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quantileRegression,
  type QuantileRegressionResult,
  type QuantileRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuantileRegressionInput { mode: string; label: string }
export interface QuantileRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuantileRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuantileRegressionInput,
): QuantileRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quantileRegression({ name: "main", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 })));
    lines.push(describe(quantileRegression({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(quantileRegression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quantileRegression({ name: "main", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 })));
    lines.push(attempt("bad-op", () => quantileRegression({ name: "main", op: "peek" } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("reconfigure", () => quantileRegression({ name: "main", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 })));
    lines.push(attempt("query-before-configure", () => quantileRegression({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => quantileRegression({ name: "other", op: "configure", matrix: [[1, 0], [1]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("bad-targets", () => quantileRegression({ name: "other", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0], tau: 0.9, iterations: 100 } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("bad-tau", () => quantileRegression({ name: "other", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 1, iterations: 100 } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("bad-iterations", () => quantileRegression({ name: "other", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 0 } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("bad-probe", () => quantileRegression({ name: "main", op: "query", probe: 0 } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("matrix-on-query", () => quantileRegression({ name: "main", op: "query", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], probe: 1 } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("secret-name", () => quantileRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quantileRegression({ name: "main", op: "status", password: "x" } as unknown as QuantileRegressionSpec)));
    lines.push(attempt("unknown-field", () => quantileRegression({ name: "main", op: "status", retries: 3 } as unknown as QuantileRegressionSpec)));
    lines.push(`clean ${describe(quantileRegression({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quantileRegression({ name: "main", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuantileRegressionSpec, QuantileRegressionResult>("quantileRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuantileRegressionSpec, QuantileRegressionResult>("quantileRegression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<QuantileRegressionSpec, QuantileRegressionResult>("quantileRegression", { name: "other", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 0 })));
    lines.push(`clean ${describe(quantileRegression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quantileRegression({ name: "main", op: "configure", matrix: [[1, 0], [1, 1], [1, 2], [1, 3], [1, 4], [1, 5], [1, 6], [1, 7]], targets: [1.1, 2.0, 2.9, 4.2, 4.8, 6.1, 6.9, 9.5], tau: 0.9, iterations: 100 })));
    const g = gate({ question: "finish quantile-regression?" });
    const status = quantileRegression({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
