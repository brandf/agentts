// benjamini-yekutieli trap test workflow (PM 2026-12-25e slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  benjaminiYekutieli,
  type BenjaminiYekutieliResult,
  type BenjaminiYekutieliSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BenjaminiYekutieliInput { mode: string; label: string }
export interface BenjaminiYekutieliOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BenjaminiYekutieliResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BenjaminiYekutieliInput,
): BenjaminiYekutieliOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(benjaminiYekutieli({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(describe(benjaminiYekutieli({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(benjaminiYekutieli({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(benjaminiYekutieli({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => benjaminiYekutieli({ name: "main", op: "peek" } as unknown as BenjaminiYekutieliSpec)));
    lines.push(attempt("reconfigure", () => benjaminiYekutieli({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => benjaminiYekutieli({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pvalues", () => benjaminiYekutieli({ name: "other", op: "configure", pvalues: [0.01], alpha: 0.05 } as unknown as BenjaminiYekutieliSpec)));
    lines.push(attempt("bad-alpha", () => benjaminiYekutieli({ name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 } as unknown as BenjaminiYekutieliSpec)));
    lines.push(attempt("bad-probe", () => benjaminiYekutieli({ name: "main", op: "query", probe: 0 } as unknown as BenjaminiYekutieliSpec)));
    lines.push(attempt("pvalues-on-query", () => benjaminiYekutieli({ name: "main", op: "query", pvalues: [0.01, 0.04, 0.03, 0.005], probe: 1 } as unknown as BenjaminiYekutieliSpec)));
    lines.push(attempt("secret-name", () => benjaminiYekutieli({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => benjaminiYekutieli({ name: "main", op: "status", password: "x" } as unknown as BenjaminiYekutieliSpec)));
    lines.push(attempt("unknown-field", () => benjaminiYekutieli({ name: "main", op: "status", retries: 3 } as unknown as BenjaminiYekutieliSpec)));
    lines.push(`clean ${describe(benjaminiYekutieli({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(benjaminiYekutieli({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BenjaminiYekutieliSpec, BenjaminiYekutieliResult>("benjaminiYekutieli", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BenjaminiYekutieliSpec, BenjaminiYekutieliResult>("benjaminiYekutieli", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<BenjaminiYekutieliSpec, BenjaminiYekutieliResult>("benjaminiYekutieli", { name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 })));
    lines.push(`clean ${describe(benjaminiYekutieli({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(benjaminiYekutieli({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    const g = gate({ question: "finish benjamini-yekutieli?" });
    const status = benjaminiYekutieli({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
