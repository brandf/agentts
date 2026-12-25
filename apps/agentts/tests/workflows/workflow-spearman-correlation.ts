// spearman-correlation trap test workflow (PM
// 2026-12-24o slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  spearmanCorrelation,
  type SpearmanCorrelationResult,
  type SpearmanCorrelationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SpearmanCorrelationInput { mode: string; label: string }
export interface SpearmanCorrelationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SpearmanCorrelationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SpearmanCorrelationInput,
): SpearmanCorrelationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(spearmanCorrelation({ name: "main", op: "configure", xs: [10, 20, 20, 40, 50, 60], ys: [3, 1, 2, 2, 5, 4] })));
    lines.push(describe(spearmanCorrelation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(spearmanCorrelation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(spearmanCorrelation({ name: "main", op: "configure", xs: [10, 20, 20, 40, 50, 60], ys: [3, 1, 2, 2, 5, 4] })));
    lines.push(attempt("bad-op", () => spearmanCorrelation({ name: "main", op: "peek" } as unknown as SpearmanCorrelationSpec)));
    lines.push(attempt("reconfigure", () => spearmanCorrelation({ name: "main", op: "configure", xs: [10, 20, 20, 40, 50, 60], ys: [3, 1, 2, 2, 5, 4] })));
    lines.push(attempt("query-before-configure", () => spearmanCorrelation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-xs", () => spearmanCorrelation({ name: "other", op: "configure", xs: [5, 5, 5], ys: [1, 2, 3] } as unknown as SpearmanCorrelationSpec)));
    lines.push(attempt("bad-ys", () => spearmanCorrelation({ name: "other", op: "configure", xs: [1, 2, 3], ys: [1, 2] } as unknown as SpearmanCorrelationSpec)));
    lines.push(attempt("bad-probe", () => spearmanCorrelation({ name: "main", op: "query", probe: 0 } as unknown as SpearmanCorrelationSpec)));
    lines.push(attempt("xs-on-query", () => spearmanCorrelation({ name: "main", op: "query", xs: [1, 2, 3], probe: 1 } as unknown as SpearmanCorrelationSpec)));
    lines.push(attempt("secret-name", () => spearmanCorrelation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => spearmanCorrelation({ name: "main", op: "status", password: "x" } as unknown as SpearmanCorrelationSpec)));
    lines.push(attempt("unknown-field", () => spearmanCorrelation({ name: "main", op: "status", retries: 3 } as unknown as SpearmanCorrelationSpec)));
    lines.push(`clean ${describe(spearmanCorrelation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(spearmanCorrelation({ name: "main", op: "configure", xs: [10, 20, 20, 40, 50, 60], ys: [3, 1, 2, 2, 5, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SpearmanCorrelationSpec, SpearmanCorrelationResult>("spearmanCorrelation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SpearmanCorrelationSpec, SpearmanCorrelationResult>("spearmanCorrelation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ys", () =>
      trap<SpearmanCorrelationSpec, SpearmanCorrelationResult>("spearmanCorrelation", { name: "other", op: "configure", xs: [1, 2, 3], ys: [7, 7, 7] })));
    lines.push(`clean ${describe(spearmanCorrelation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(spearmanCorrelation({ name: "main", op: "configure", xs: [10, 20, 20, 40, 50, 60], ys: [3, 1, 2, 2, 5, 4] })));
    const g = gate({ question: "finish spearman-correlation?" });
    const status = spearmanCorrelation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
