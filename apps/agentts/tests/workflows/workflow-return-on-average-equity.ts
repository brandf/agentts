// return-on-average-equity trap test workflow (sequence 2026-12-25an slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  returnOnAverageEquity,
  type ReturnOnAverageEquityResult,
  type ReturnOnAverageEquitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReturnOnAverageEquityInput { mode: string; label: string }
export interface ReturnOnAverageEquityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReturnOnAverageEquityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReturnOnAverageEquityInput,
): ReturnOnAverageEquityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(returnOnAverageEquity({ name: "main", op: "configure", roaefigures: [120, 1000, 300] })));
    lines.push(describe(returnOnAverageEquity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(returnOnAverageEquity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(returnOnAverageEquity({ name: "main", op: "configure", roaefigures: [120, 1000, 300] })));
    lines.push(attempt("bad-op", () => returnOnAverageEquity({ name: "main", op: "peek" } as unknown as ReturnOnAverageEquitySpec)));
    lines.push(attempt("reconfigure", () => returnOnAverageEquity({ name: "main", op: "configure", roaefigures: [120, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => returnOnAverageEquity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-roaefigures", () => returnOnAverageEquity({ name: "other", op: "configure", roaefigures: [] } as unknown as ReturnOnAverageEquitySpec)));
    lines.push(attempt("bad-probe", () => returnOnAverageEquity({ name: "main", op: "query", probe: 0 } as unknown as ReturnOnAverageEquitySpec)));
    lines.push(attempt("roaefigures-on-query", () => returnOnAverageEquity({ name: "main", op: "query", roaefigures: [120, 1000, 300], probe: 1 } as unknown as ReturnOnAverageEquitySpec)));
    lines.push(attempt("secret-name", () => returnOnAverageEquity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => returnOnAverageEquity({ name: "main", op: "status", password: "x" } as unknown as ReturnOnAverageEquitySpec)));
    lines.push(attempt("unknown-field", () => returnOnAverageEquity({ name: "main", op: "status", retries: 3 } as unknown as ReturnOnAverageEquitySpec)));
    lines.push(`clean ${describe(returnOnAverageEquity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(returnOnAverageEquity({ name: "main", op: "configure", roaefigures: [120, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReturnOnAverageEquitySpec, ReturnOnAverageEquityResult>("returnOnAverageEquity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReturnOnAverageEquitySpec, ReturnOnAverageEquityResult>("returnOnAverageEquity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-roaefigures", () =>
      trap<ReturnOnAverageEquitySpec, ReturnOnAverageEquityResult>("returnOnAverageEquity", { name: "other", op: "configure", roaefigures: [] })));
    lines.push(`clean ${describe(returnOnAverageEquity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(returnOnAverageEquity({ name: "main", op: "configure", roaefigures: [120, 1000, 300] })));
    const g = gate({ question: "finish return-on-average-equity?" });
    const status = returnOnAverageEquity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
