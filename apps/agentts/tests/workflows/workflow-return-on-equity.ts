// return-on-equity trap test workflow (sequence 2026-12-25ad slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  returnOnEquity,
  type ReturnOnEquityResult,
  type ReturnOnEquitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReturnOnEquityInput { mode: string; label: string }
export interface ReturnOnEquityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReturnOnEquityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReturnOnEquityInput,
): ReturnOnEquityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(returnOnEquity({ name: "main", op: "configure", equitybase: [18, 120, 200] })));
    lines.push(describe(returnOnEquity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(returnOnEquity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(returnOnEquity({ name: "main", op: "configure", equitybase: [18, 120, 200] })));
    lines.push(attempt("bad-op", () => returnOnEquity({ name: "main", op: "peek" } as unknown as ReturnOnEquitySpec)));
    lines.push(attempt("reconfigure", () => returnOnEquity({ name: "main", op: "configure", equitybase: [18, 120, 200] })));
    lines.push(attempt("query-before-configure", () => returnOnEquity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-equitybase", () => returnOnEquity({ name: "other", op: "configure", equitybase: [] } as unknown as ReturnOnEquitySpec)));
    lines.push(attempt("bad-probe", () => returnOnEquity({ name: "main", op: "query", probe: 0 } as unknown as ReturnOnEquitySpec)));
    lines.push(attempt("equitybase-on-query", () => returnOnEquity({ name: "main", op: "query", equitybase: [18, 120, 200], probe: 1 } as unknown as ReturnOnEquitySpec)));
    lines.push(attempt("secret-name", () => returnOnEquity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => returnOnEquity({ name: "main", op: "status", password: "x" } as unknown as ReturnOnEquitySpec)));
    lines.push(attempt("unknown-field", () => returnOnEquity({ name: "main", op: "status", retries: 3 } as unknown as ReturnOnEquitySpec)));
    lines.push(`clean ${describe(returnOnEquity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(returnOnEquity({ name: "main", op: "configure", equitybase: [18, 120, 200] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReturnOnEquitySpec, ReturnOnEquityResult>("returnOnEquity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReturnOnEquitySpec, ReturnOnEquityResult>("returnOnEquity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-equitybase", () =>
      trap<ReturnOnEquitySpec, ReturnOnEquityResult>("returnOnEquity", { name: "other", op: "configure", equitybase: [] })));
    lines.push(`clean ${describe(returnOnEquity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(returnOnEquity({ name: "main", op: "configure", equitybase: [18, 120, 200] })));
    const g = gate({ question: "finish return-on-equity?" });
    const status = returnOnEquity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
