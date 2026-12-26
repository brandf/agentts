// queryability-ratio trap test workflow (sequence 2026-12-25bh slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  queryabilityRatio,
  type QueryabilityRatioResult,
  type QueryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QueryabilityRatioInput { mode: string; label: string }
export interface QueryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QueryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QueryabilityRatioInput,
): QueryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(queryabilityRatio({ name: "main", op: "configure", queryabilityfigures: [930, 1000, 810] })));
    lines.push(describe(queryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(queryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(queryabilityRatio({ name: "main", op: "configure", queryabilityfigures: [930, 1000, 810] })));
    lines.push(attempt("bad-op", () => queryabilityRatio({ name: "main", op: "peek" } as unknown as QueryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => queryabilityRatio({ name: "main", op: "configure", queryabilityfigures: [930, 1000, 810] })));
    lines.push(attempt("query-before-configure", () => queryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-queryabilityfigures", () => queryabilityRatio({ name: "other", op: "configure", queryabilityfigures: [] } as unknown as QueryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => queryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as QueryabilityRatioSpec)));
    lines.push(attempt("queryabilityfigures-on-query", () => queryabilityRatio({ name: "main", op: "query", queryabilityfigures: [930, 1000, 810], probe: 1 } as unknown as QueryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => queryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => queryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as QueryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => queryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as QueryabilityRatioSpec)));
    lines.push(`clean ${describe(queryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(queryabilityRatio({ name: "main", op: "configure", queryabilityfigures: [930, 1000, 810] })));
    lines.push(attempt("direct-garbage", () =>
      trap<QueryabilityRatioSpec, QueryabilityRatioResult>("queryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QueryabilityRatioSpec, QueryabilityRatioResult>("queryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-queryabilityfigures", () =>
      trap<QueryabilityRatioSpec, QueryabilityRatioResult>("queryabilityRatio", { name: "other", op: "configure", queryabilityfigures: [] })));
    lines.push(`clean ${describe(queryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(queryabilityRatio({ name: "main", op: "configure", queryabilityfigures: [930, 1000, 810] })));
    const g = gate({ question: "finish queryability-ratio?" });
    const status = queryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
