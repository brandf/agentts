// cash-flow-margin trap test workflow (sequence 2026-12-25ah slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cashFlowMargin,
  type CashFlowMarginResult,
  type CashFlowMarginSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CashFlowMarginInput { mode: string; label: string }
export interface CashFlowMarginOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CashFlowMarginResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CashFlowMarginInput,
): CashFlowMarginOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cashFlowMargin({ name: "main", op: "configure", cashmarginfigures: [45, 300, 15] })));
    lines.push(describe(cashFlowMargin({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cashFlowMargin({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cashFlowMargin({ name: "main", op: "configure", cashmarginfigures: [45, 300, 15] })));
    lines.push(attempt("bad-op", () => cashFlowMargin({ name: "main", op: "peek" } as unknown as CashFlowMarginSpec)));
    lines.push(attempt("reconfigure", () => cashFlowMargin({ name: "main", op: "configure", cashmarginfigures: [45, 300, 15] })));
    lines.push(attempt("query-before-configure", () => cashFlowMargin({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cashmarginfigures", () => cashFlowMargin({ name: "other", op: "configure", cashmarginfigures: [] } as unknown as CashFlowMarginSpec)));
    lines.push(attempt("bad-probe", () => cashFlowMargin({ name: "main", op: "query", probe: 0 } as unknown as CashFlowMarginSpec)));
    lines.push(attempt("cashmarginfigures-on-query", () => cashFlowMargin({ name: "main", op: "query", cashmarginfigures: [45, 300, 15], probe: 1 } as unknown as CashFlowMarginSpec)));
    lines.push(attempt("secret-name", () => cashFlowMargin({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cashFlowMargin({ name: "main", op: "status", password: "x" } as unknown as CashFlowMarginSpec)));
    lines.push(attempt("unknown-field", () => cashFlowMargin({ name: "main", op: "status", retries: 3 } as unknown as CashFlowMarginSpec)));
    lines.push(`clean ${describe(cashFlowMargin({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cashFlowMargin({ name: "main", op: "configure", cashmarginfigures: [45, 300, 15] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CashFlowMarginSpec, CashFlowMarginResult>("cashFlowMargin", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CashFlowMarginSpec, CashFlowMarginResult>("cashFlowMargin", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cashmarginfigures", () =>
      trap<CashFlowMarginSpec, CashFlowMarginResult>("cashFlowMargin", { name: "other", op: "configure", cashmarginfigures: [] })));
    lines.push(`clean ${describe(cashFlowMargin({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cashFlowMargin({ name: "main", op: "configure", cashmarginfigures: [45, 300, 15] })));
    const g = gate({ question: "finish cash-flow-margin?" });
    const status = cashFlowMargin({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
