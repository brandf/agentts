// poisson-regression trap test workflow (PM 2026-12-24v slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  poissonRegression,
  type PoissonRegressionResult,
  type PoissonRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PoissonRegressionInput { mode: string; label: string }
export interface PoissonRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PoissonRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PoissonRegressionInput,
): PoissonRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(poissonRegression({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 50 })));
    lines.push(describe(poissonRegression({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(poissonRegression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(poissonRegression({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 50 })));
    lines.push(attempt("bad-op", () => poissonRegression({ name: "main", op: "peek" } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("reconfigure", () => poissonRegression({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 50 })));
    lines.push(attempt("query-before-configure", () => poissonRegression({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inputs", () => poissonRegression({ name: "other", op: "configure", inputs: [0], targets: [1, 2, 3, 5, 8, 13], iterations: 50 } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("bad-targets", () => poissonRegression({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, -1], iterations: 50 } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("bad-iterations", () => poissonRegression({ name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 0 } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("bad-probe", () => poissonRegression({ name: "main", op: "query", probe: 0 } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("inputs-on-query", () => poissonRegression({ name: "main", op: "query", inputs: [0, 1, 2, 3, 4, 5], probe: 1 } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("secret-name", () => poissonRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => poissonRegression({ name: "main", op: "status", password: "x" } as unknown as PoissonRegressionSpec)));
    lines.push(attempt("unknown-field", () => poissonRegression({ name: "main", op: "status", retries: 3 } as unknown as PoissonRegressionSpec)));
    lines.push(`clean ${describe(poissonRegression({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(poissonRegression({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PoissonRegressionSpec, PoissonRegressionResult>("poissonRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PoissonRegressionSpec, PoissonRegressionResult>("poissonRegression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<PoissonRegressionSpec, PoissonRegressionResult>("poissonRegression", { name: "other", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 0 })));
    lines.push(`clean ${describe(poissonRegression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(poissonRegression({ name: "main", op: "configure", inputs: [0, 1, 2, 3, 4, 5], targets: [1, 2, 3, 5, 8, 13], iterations: 50 })));
    const g = gate({ question: "finish poisson-regression?" });
    const status = poissonRegression({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
