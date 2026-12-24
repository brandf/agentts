// lasso-regression trap test workflow (PM
// 2026-12-24j slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lassoRegression,
  type LassoRegressionResult,
  type LassoRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LassoRegressionInput { mode: string; label: string }
export interface LassoRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LassoRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LassoRegressionInput,
): LassoRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lassoRegression({ name: "main", op: "configure", samples: [[1, 0], [0, 1], [1, 1], [2, 1]], targets: [3, 1, 4, 7], lambda: 1, iterations: 50 })));
    lines.push(describe(lassoRegression({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(lassoRegression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lassoRegression({ name: "main", op: "configure", samples: [[1, 0], [0, 1], [1, 1], [2, 1]], targets: [3, 1, 4, 7], lambda: 1, iterations: 50 })));
    lines.push(attempt("bad-op", () => lassoRegression({ name: "main", op: "peek" } as unknown as LassoRegressionSpec)));
    lines.push(attempt("reconfigure", () => lassoRegression({ name: "main", op: "configure", samples: [[1, 0], [0, 1], [1, 1], [2, 1]], targets: [3, 1, 4, 7], lambda: 1, iterations: 50 })));
    lines.push(attempt("query-before-configure", () => lassoRegression({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-samples", () => lassoRegression({ name: "other", op: "configure", samples: [[1, 0], [0]], targets: [3, 1], lambda: 1, iterations: 50 } as unknown as LassoRegressionSpec)));
    lines.push(attempt("bad-targets", () => lassoRegression({ name: "other", op: "configure", samples: [[1, 0], [0, 1]], targets: [3], lambda: 1, iterations: 50 } as unknown as LassoRegressionSpec)));
    lines.push(attempt("bad-lambda", () => lassoRegression({ name: "other", op: "configure", samples: [[1, 0], [0, 1]], targets: [3, 1], lambda: 0, iterations: 50 } as unknown as LassoRegressionSpec)));
    lines.push(attempt("bad-iterations", () => lassoRegression({ name: "other", op: "configure", samples: [[1, 0], [0, 1]], targets: [3, 1], lambda: 1, iterations: 0 } as unknown as LassoRegressionSpec)));
    lines.push(attempt("bad-probe", () => lassoRegression({ name: "main", op: "query", probe: 0 } as unknown as LassoRegressionSpec)));
    lines.push(attempt("samples-on-query", () => lassoRegression({ name: "main", op: "query", samples: [[1, 0], [0, 1]], probe: 1 } as unknown as LassoRegressionSpec)));
    lines.push(attempt("secret-name", () => lassoRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lassoRegression({ name: "main", op: "status", password: "x" } as unknown as LassoRegressionSpec)));
    lines.push(attempt("unknown-field", () => lassoRegression({ name: "main", op: "status", retries: 3 } as unknown as LassoRegressionSpec)));
    lines.push(`clean ${describe(lassoRegression({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lassoRegression({ name: "main", op: "configure", samples: [[1, 0], [0, 1], [1, 1], [2, 1]], targets: [3, 1, 4, 7], lambda: 1, iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LassoRegressionSpec, LassoRegressionResult>("lassoRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LassoRegressionSpec, LassoRegressionResult>("lassoRegression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lambda", () =>
      trap<LassoRegressionSpec, LassoRegressionResult>("lassoRegression", { name: "other", op: "configure", samples: [[1, 0], [0, 1]], targets: [3, 1], lambda: 0, iterations: 50 })));
    lines.push(`clean ${describe(lassoRegression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lassoRegression({ name: "main", op: "configure", samples: [[1, 0], [0, 1], [1, 1], [2, 1]], targets: [3, 1, 4, 7], lambda: 1, iterations: 50 })));
    const g = gate({ question: "finish lasso-regression?" });
    const status = lassoRegression({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
