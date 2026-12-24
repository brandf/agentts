// range-minimum-query trap test workflow (PM
// 2026-12-23x slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rangeMinimumQuery,
  type RangeMinimumQueryResult,
  type RangeMinimumQuerySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RangeMinimumQueryInput { mode: string; label: string }
export interface RangeMinimumQueryOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RangeMinimumQueryResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RangeMinimumQueryInput,
): RangeMinimumQueryOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "configure", series: [5, 2, 8, 1, 9, 3] })));
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "query", lo: 0, hi: 5 })));
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "query", lo: 1, hi: 2 })));
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "configure", series: [5, 2, 8, 1, 9, 3] })));
    lines.push(attempt("bad-op", () => rangeMinimumQuery({ name: "main", op: "peek" } as unknown as RangeMinimumQuerySpec)));
    lines.push(attempt("reconfigure", () => rangeMinimumQuery({ name: "main", op: "configure", series: [1] })));
    lines.push(attempt("query-before-configure", () => rangeMinimumQuery({ name: "fresh", op: "query", lo: 0, hi: 1 })));
    lines.push(attempt("bad-range", () => rangeMinimumQuery({ name: "main", op: "query", lo: 4, hi: 2 })));
    lines.push(attempt("bad-range-oob", () => rangeMinimumQuery({ name: "main", op: "query", lo: 0, hi: 99 })));
    lines.push(attempt("empty-series", () => rangeMinimumQuery({ name: "other", op: "configure", series: [] })));
    lines.push(attempt("series-on-query", () => rangeMinimumQuery({ name: "main", op: "query", lo: 0, hi: 1, series: [1] })));
    lines.push(attempt("secret-name", () => rangeMinimumQuery({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rangeMinimumQuery({ name: "main", op: "status", password: "x" } as unknown as RangeMinimumQuerySpec)));
    lines.push(attempt("unknown-field", () => rangeMinimumQuery({ name: "main", op: "status", retries: 3 } as unknown as RangeMinimumQuerySpec)));

    lines.push(`clean ${describe(rangeMinimumQuery({ name: "main", op: "query", lo: 0, hi: 5 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "configure", series: [5, 2, 8, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RangeMinimumQuerySpec, RangeMinimumQueryResult>("rangeMinimumQuery", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RangeMinimumQuerySpec, RangeMinimumQueryResult>("rangeMinimumQuery", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-range", () =>
      trap<RangeMinimumQuerySpec, RangeMinimumQueryResult>("rangeMinimumQuery", { name: "main", op: "query", lo: "0", hi: 2 })));
    lines.push(`clean ${describe(rangeMinimumQuery({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rangeMinimumQuery({ name: "main", op: "configure", series: [5, 2, 8, 1, 9, 3] })));
    const g = gate({ question: "finish range-minimum-query?" });
    const status = rangeMinimumQuery({ name: "main", op: "query", lo: 0, hi: 5 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
