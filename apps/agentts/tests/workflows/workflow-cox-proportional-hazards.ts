// cox-proportional-hazards trap test workflow (PM
// 2026-12-24r slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  coxProportionalHazards,
  type CoxProportionalHazardsResult,
  type CoxProportionalHazardsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CoxProportionalHazardsInput { mode: string; label: string }
export interface CoxProportionalHazardsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CoxProportionalHazardsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CoxProportionalHazardsInput,
): CoxProportionalHazardsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(coxProportionalHazards({ name: "main", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 })));
    lines.push(describe(coxProportionalHazards({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(coxProportionalHazards({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(coxProportionalHazards({ name: "main", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 })));
    lines.push(attempt("bad-op", () => coxProportionalHazards({ name: "main", op: "peek" } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("reconfigure", () => coxProportionalHazards({ name: "main", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 })));
    lines.push(attempt("query-before-configure", () => coxProportionalHazards({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-times", () => coxProportionalHazards({ name: "other", op: "configure", times: [5, -1, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("bad-events", () => coxProportionalHazards({ name: "other", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 2, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("bad-covariates", () => coxProportionalHazards({ name: "other", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0]], iterations: 50 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("bad-iterations", () => coxProportionalHazards({ name: "other", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 0 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("bad-probe", () => coxProportionalHazards({ name: "main", op: "query", probe: 0 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("times-on-query", () => coxProportionalHazards({ name: "main", op: "query", times: [5, 8, 3, 12, 7, 20, 4, 15], probe: 1 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("secret-name", () => coxProportionalHazards({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => coxProportionalHazards({ name: "main", op: "status", password: "x" } as unknown as CoxProportionalHazardsSpec)));
    lines.push(attempt("unknown-field", () => coxProportionalHazards({ name: "main", op: "status", retries: 3 } as unknown as CoxProportionalHazardsSpec)));
    lines.push(`clean ${describe(coxProportionalHazards({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(coxProportionalHazards({ name: "main", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CoxProportionalHazardsSpec, CoxProportionalHazardsResult>("coxProportionalHazards", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CoxProportionalHazardsSpec, CoxProportionalHazardsResult>("coxProportionalHazards", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<CoxProportionalHazardsSpec, CoxProportionalHazardsResult>("coxProportionalHazards", { name: "other", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 0 })));
    lines.push(`clean ${describe(coxProportionalHazards({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(coxProportionalHazards({ name: "main", op: "configure", times: [5, 8, 3, 12, 7, 20, 4, 15], events: [1, 1, 1, 0, 1, 0, 1, 1], covariates: [[1, 0.5], [0, 1.2], [1, 1.8], [0, 0.3], [0, 0.9], [1, 0.1], [0, 2.1], [1, 0.7]], iterations: 50 })));
    const g = gate({ question: "finish cox-proportional-hazards?" });
    const status = coxProportionalHazards({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
