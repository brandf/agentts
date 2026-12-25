// adjusted-r-squared trap test workflow (PM 2026-12-24z slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adjustedRSquared,
  type AdjustedRSquaredResult,
  type AdjustedRSquaredSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdjustedRSquaredInput { mode: string; label: string }
export interface AdjustedRSquaredOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdjustedRSquaredResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdjustedRSquaredInput,
): AdjustedRSquaredOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adjustedRSquared({ name: "main", op: "configure", rsquared: 0.8, observations: 20, predictors: 3 })));
    lines.push(describe(adjustedRSquared({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adjustedRSquared({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adjustedRSquared({ name: "main", op: "configure", rsquared: 0.8, observations: 20, predictors: 3 })));
    lines.push(attempt("bad-op", () => adjustedRSquared({ name: "main", op: "peek" } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("reconfigure", () => adjustedRSquared({ name: "main", op: "configure", rsquared: 0.8, observations: 20, predictors: 3 })));
    lines.push(attempt("query-before-configure", () => adjustedRSquared({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rsquared", () => adjustedRSquared({ name: "other", op: "configure", rsquared: 2, observations: 20, predictors: 3 } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("bad-observations", () => adjustedRSquared({ name: "other", op: "configure", rsquared: 0.8, observations: 2, predictors: 3 } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("bad-predictors", () => adjustedRSquared({ name: "other", op: "configure", rsquared: 0.8, observations: 20, predictors: 0 } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("bad-probe", () => adjustedRSquared({ name: "main", op: "query", probe: 0 } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("rsquared-on-query", () => adjustedRSquared({ name: "main", op: "query", rsquared: 0.8, probe: 1 } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("secret-name", () => adjustedRSquared({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adjustedRSquared({ name: "main", op: "status", password: "x" } as unknown as AdjustedRSquaredSpec)));
    lines.push(attempt("unknown-field", () => adjustedRSquared({ name: "main", op: "status", retries: 3 } as unknown as AdjustedRSquaredSpec)));
    lines.push(`clean ${describe(adjustedRSquared({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adjustedRSquared({ name: "main", op: "configure", rsquared: 0.8, observations: 20, predictors: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdjustedRSquaredSpec, AdjustedRSquaredResult>("adjustedRSquared", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdjustedRSquaredSpec, AdjustedRSquaredResult>("adjustedRSquared", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-predictors", () =>
      trap<AdjustedRSquaredSpec, AdjustedRSquaredResult>("adjustedRSquared", { name: "other", op: "configure", rsquared: 0.8, observations: 20, predictors: 0 })));
    lines.push(`clean ${describe(adjustedRSquared({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adjustedRSquared({ name: "main", op: "configure", rsquared: 0.8, observations: 20, predictors: 3 })));
    const g = gate({ question: "finish adjusted-r-squared?" });
    const status = adjustedRSquared({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
