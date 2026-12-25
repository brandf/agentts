// bayesian-optimization trap test workflow (PM
// 2026-12-24s slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bayesianOptimization,
  type BayesianOptimizationResult,
  type BayesianOptimizationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BayesianOptimizationInput { mode: string; label: string }
export interface BayesianOptimizationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BayesianOptimizationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BayesianOptimizationInput,
): BayesianOptimizationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bayesianOptimization({ name: "main", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 })));
    lines.push(describe(bayesianOptimization({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bayesianOptimization({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bayesianOptimization({ name: "main", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 })));
    lines.push(attempt("bad-op", () => bayesianOptimization({ name: "main", op: "peek" } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("reconfigure", () => bayesianOptimization({ name: "main", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 })));
    lines.push(attempt("query-before-configure", () => bayesianOptimization({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-candidates", () => bayesianOptimization({ name: "other", op: "configure", candidates: [0, 0.5, 0.5, 1.5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("bad-values", () => bayesianOptimization({ name: "other", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5], observed: [0, 5, 10], lengthscale: 1, iterations: 4 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("bad-observed", () => bayesianOptimization({ name: "other", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 99], lengthscale: 1, iterations: 4 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("bad-lengthscale", () => bayesianOptimization({ name: "other", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 0, iterations: 4 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("bad-iterations", () => bayesianOptimization({ name: "other", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 0 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("bad-probe", () => bayesianOptimization({ name: "main", op: "query", probe: 0 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("candidates-on-query", () => bayesianOptimization({ name: "main", op: "query", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], probe: 1 } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("secret-name", () => bayesianOptimization({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bayesianOptimization({ name: "main", op: "status", password: "x" } as unknown as BayesianOptimizationSpec)));
    lines.push(attempt("unknown-field", () => bayesianOptimization({ name: "main", op: "status", retries: 3 } as unknown as BayesianOptimizationSpec)));
    lines.push(`clean ${describe(bayesianOptimization({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bayesianOptimization({ name: "main", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BayesianOptimizationSpec, BayesianOptimizationResult>("bayesianOptimization", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BayesianOptimizationSpec, BayesianOptimizationResult>("bayesianOptimization", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<BayesianOptimizationSpec, BayesianOptimizationResult>("bayesianOptimization", { name: "other", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 0 })));
    lines.push(`clean ${describe(bayesianOptimization({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bayesianOptimization({ name: "main", op: "configure", candidates: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5], values: [0.2, 0.5, 0.9, 1.4, 1.1, 0.6, 0.8, 1.6, 2.2, 1.5, 0.7], observed: [0, 5, 10], lengthscale: 1, iterations: 4 })));
    const g = gate({ question: "finish bayesian-optimization?" });
    const status = bayesianOptimization({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
