// pseudo-r-squared trap test workflow (PM 2026-12-25b slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pseudoRSquared,
  type PseudoRSquaredResult,
  type PseudoRSquaredSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PseudoRSquaredInput { mode: string; label: string }
export interface PseudoRSquaredOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PseudoRSquaredResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PseudoRSquaredInput,
): PseudoRSquaredOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pseudoRSquared({ name: "main", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 3 })));
    lines.push(describe(pseudoRSquared({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pseudoRSquared({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pseudoRSquared({ name: "main", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 3 })));
    lines.push(attempt("bad-op", () => pseudoRSquared({ name: "main", op: "peek" } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("reconfigure", () => pseudoRSquared({ name: "main", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 3 })));
    lines.push(attempt("query-before-configure", () => pseudoRSquared({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-loglikelihood", () => pseudoRSquared({ name: "other", op: "configure", loglikelihood: 0, nullloglikelihood: -50, observations: 20, parameters: 3 } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("bad-nullloglikelihood", () => pseudoRSquared({ name: "other", op: "configure", loglikelihood: -40, nullloglikelihood: 0, observations: 20, parameters: 3 } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("bad-observations", () => pseudoRSquared({ name: "other", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 2, parameters: 3 } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("bad-parameters", () => pseudoRSquared({ name: "other", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 0 } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("bad-probe", () => pseudoRSquared({ name: "main", op: "query", probe: 0 } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("loglikelihood-on-query", () => pseudoRSquared({ name: "main", op: "query", loglikelihood: -40, probe: 1 } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("secret-name", () => pseudoRSquared({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pseudoRSquared({ name: "main", op: "status", password: "x" } as unknown as PseudoRSquaredSpec)));
    lines.push(attempt("unknown-field", () => pseudoRSquared({ name: "main", op: "status", retries: 3 } as unknown as PseudoRSquaredSpec)));
    lines.push(`clean ${describe(pseudoRSquared({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pseudoRSquared({ name: "main", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PseudoRSquaredSpec, PseudoRSquaredResult>("pseudoRSquared", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PseudoRSquaredSpec, PseudoRSquaredResult>("pseudoRSquared", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-parameters", () =>
      trap<PseudoRSquaredSpec, PseudoRSquaredResult>("pseudoRSquared", { name: "other", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 0 })));
    lines.push(`clean ${describe(pseudoRSquared({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pseudoRSquared({ name: "main", op: "configure", loglikelihood: -40, nullloglikelihood: -50, observations: 20, parameters: 3 })));
    const g = gate({ question: "finish pseudo-r-squared?" });
    const status = pseudoRSquared({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
