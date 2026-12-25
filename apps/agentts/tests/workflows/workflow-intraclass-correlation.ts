// intraclass-correlation trap test workflow (PM 2026-12-25c slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  intraclassCorrelation,
  type IntraclassCorrelationResult,
  type IntraclassCorrelationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IntraclassCorrelationInput { mode: string; label: string }
export interface IntraclassCorrelationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IntraclassCorrelationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IntraclassCorrelationInput,
): IntraclassCorrelationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(intraclassCorrelation({ name: "main", op: "configure", ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]] })));
    lines.push(describe(intraclassCorrelation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(intraclassCorrelation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(intraclassCorrelation({ name: "main", op: "configure", ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]] })));
    lines.push(attempt("bad-op", () => intraclassCorrelation({ name: "main", op: "peek" } as unknown as IntraclassCorrelationSpec)));
    lines.push(attempt("reconfigure", () => intraclassCorrelation({ name: "main", op: "configure", ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]] })));
    lines.push(attempt("query-before-configure", () => intraclassCorrelation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ratings", () => intraclassCorrelation({ name: "other", op: "configure", ratings: [[9, 8]] } as unknown as IntraclassCorrelationSpec)));
    lines.push(attempt("bad-probe", () => intraclassCorrelation({ name: "main", op: "query", probe: 0 } as unknown as IntraclassCorrelationSpec)));
    lines.push(attempt("ratings-on-query", () => intraclassCorrelation({ name: "main", op: "query", ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]], probe: 1 } as unknown as IntraclassCorrelationSpec)));
    lines.push(attempt("secret-name", () => intraclassCorrelation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => intraclassCorrelation({ name: "main", op: "status", password: "x" } as unknown as IntraclassCorrelationSpec)));
    lines.push(attempt("unknown-field", () => intraclassCorrelation({ name: "main", op: "status", retries: 3 } as unknown as IntraclassCorrelationSpec)));
    lines.push(`clean ${describe(intraclassCorrelation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(intraclassCorrelation({ name: "main", op: "configure", ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IntraclassCorrelationSpec, IntraclassCorrelationResult>("intraclassCorrelation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IntraclassCorrelationSpec, IntraclassCorrelationResult>("intraclassCorrelation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ratings", () =>
      trap<IntraclassCorrelationSpec, IntraclassCorrelationResult>("intraclassCorrelation", { name: "other", op: "configure", ratings: [[9, 8]] })));
    lines.push(`clean ${describe(intraclassCorrelation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(intraclassCorrelation({ name: "main", op: "configure", ratings: [[9, 8, 10], [6, 5, 7], [8, 9, 8], [4, 5, 3]] })));
    const g = gate({ question: "finish intraclass-correlation?" });
    const status = intraclassCorrelation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
