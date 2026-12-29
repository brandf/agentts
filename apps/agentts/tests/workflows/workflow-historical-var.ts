// historical-var trap test workflow (sequence 2026-12-29i slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  historicalVar,
  type HistoricalVarResult,
  type HistoricalVarSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HistoricalVarInput { mode: string; label: string }
export interface HistoricalVarOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HistoricalVarResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HistoricalVarInput,
): HistoricalVarOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(historicalVar({ name: "main", op: "configure", histvarfigures: [0.45, 5] })));
    lines.push(describe(historicalVar({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(historicalVar({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(historicalVar({ name: "main", op: "configure", histvarfigures: [0.45, 5] })));
    lines.push(attempt("bad-op", () => historicalVar({ name: "main", op: "peek" } as unknown as HistoricalVarSpec)));
    lines.push(attempt("reconfigure", () => historicalVar({ name: "main", op: "configure", histvarfigures: [0.45, 5] })));
    lines.push(attempt("query-before-configure", () => historicalVar({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-histvarfigures", () => historicalVar({ name: "other", op: "configure", histvarfigures: [] } as unknown as HistoricalVarSpec)));
    lines.push(attempt("bad-probe", () => historicalVar({ name: "main", op: "query", probe: 0 } as unknown as HistoricalVarSpec)));
    lines.push(attempt("histvarfigures-on-query", () => historicalVar({ name: "main", op: "query", histvarfigures: [0.45, 5], probe: 1 } as unknown as HistoricalVarSpec)));
    lines.push(attempt("secret-name", () => historicalVar({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => historicalVar({ name: "main", op: "status", password: "x" } as unknown as HistoricalVarSpec)));
    lines.push(attempt("unknown-field", () => historicalVar({ name: "main", op: "status", retries: 3 } as unknown as HistoricalVarSpec)));
    lines.push(`clean ${describe(historicalVar({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(historicalVar({ name: "main", op: "configure", histvarfigures: [0.45, 5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HistoricalVarSpec, HistoricalVarResult>("historicalVar", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HistoricalVarSpec, HistoricalVarResult>("historicalVar", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-histvarfigures", () =>
      trap<HistoricalVarSpec, HistoricalVarResult>("historicalVar", { name: "other", op: "configure", histvarfigures: [] })));
    lines.push(`clean ${describe(historicalVar({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(historicalVar({ name: "main", op: "configure", histvarfigures: [0.45, 5] })));
    const g = gate({ question: "finish historical-var?" });
    const status = historicalVar({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
