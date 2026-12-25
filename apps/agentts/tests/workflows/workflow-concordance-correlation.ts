// concordance-correlation trap test workflow (PM 2026-12-25i slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  concordanceCorrelation,
  type ConcordanceCorrelationResult,
  type ConcordanceCorrelationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConcordanceCorrelationInput { mode: string; label: string }
export interface ConcordanceCorrelationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConcordanceCorrelationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConcordanceCorrelationInput,
): ConcordanceCorrelationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(concordanceCorrelation({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5, 2.2, 3.9, 4.4, 6] })));
    lines.push(describe(concordanceCorrelation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(concordanceCorrelation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(concordanceCorrelation({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5, 2.2, 3.9, 4.4, 6] })));
    lines.push(attempt("bad-op", () => concordanceCorrelation({ name: "main", op: "peek" } as unknown as ConcordanceCorrelationSpec)));
    lines.push(attempt("reconfigure", () => concordanceCorrelation({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5, 2.2, 3.9, 4.4, 6] })));
    lines.push(attempt("query-before-configure", () => concordanceCorrelation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-x", () => concordanceCorrelation({ name: "other", op: "configure", x: [1], y: [1.5, 2.2, 3.9, 4.4, 6] } as unknown as ConcordanceCorrelationSpec)));
    lines.push(attempt("bad-y", () => concordanceCorrelation({ name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5] } as unknown as ConcordanceCorrelationSpec)));
    lines.push(attempt("bad-probe", () => concordanceCorrelation({ name: "main", op: "query", probe: 0 } as unknown as ConcordanceCorrelationSpec)));
    lines.push(attempt("x-on-query", () => concordanceCorrelation({ name: "main", op: "query", x: [1, 2, 3, 4, 5], probe: 1 } as unknown as ConcordanceCorrelationSpec)));
    lines.push(attempt("secret-name", () => concordanceCorrelation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => concordanceCorrelation({ name: "main", op: "status", password: "x" } as unknown as ConcordanceCorrelationSpec)));
    lines.push(attempt("unknown-field", () => concordanceCorrelation({ name: "main", op: "status", retries: 3 } as unknown as ConcordanceCorrelationSpec)));
    lines.push(`clean ${describe(concordanceCorrelation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(concordanceCorrelation({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5, 2.2, 3.9, 4.4, 6] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConcordanceCorrelationSpec, ConcordanceCorrelationResult>("concordanceCorrelation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConcordanceCorrelationSpec, ConcordanceCorrelationResult>("concordanceCorrelation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-y", () =>
      trap<ConcordanceCorrelationSpec, ConcordanceCorrelationResult>("concordanceCorrelation", { name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5] })));
    lines.push(`clean ${describe(concordanceCorrelation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(concordanceCorrelation({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.5, 2.2, 3.9, 4.4, 6] })));
    const g = gate({ question: "finish concordance-correlation?" });
    const status = concordanceCorrelation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
