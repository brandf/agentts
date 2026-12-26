// cash-flow-to-debt trap test workflow (sequence 2026-12-25aj slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cashFlowToDebt,
  type CashFlowToDebtResult,
  type CashFlowToDebtSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CashFlowToDebtInput { mode: string; label: string }
export interface CashFlowToDebtOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CashFlowToDebtResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CashFlowToDebtInput,
): CashFlowToDebtOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cashFlowToDebt({ name: "main", op: "configure", cfdebtfigures: [180, 600, 30] })));
    lines.push(describe(cashFlowToDebt({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cashFlowToDebt({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cashFlowToDebt({ name: "main", op: "configure", cfdebtfigures: [180, 600, 30] })));
    lines.push(attempt("bad-op", () => cashFlowToDebt({ name: "main", op: "peek" } as unknown as CashFlowToDebtSpec)));
    lines.push(attempt("reconfigure", () => cashFlowToDebt({ name: "main", op: "configure", cfdebtfigures: [180, 600, 30] })));
    lines.push(attempt("query-before-configure", () => cashFlowToDebt({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cfdebtfigures", () => cashFlowToDebt({ name: "other", op: "configure", cfdebtfigures: [] } as unknown as CashFlowToDebtSpec)));
    lines.push(attempt("bad-probe", () => cashFlowToDebt({ name: "main", op: "query", probe: 0 } as unknown as CashFlowToDebtSpec)));
    lines.push(attempt("cfdebtfigures-on-query", () => cashFlowToDebt({ name: "main", op: "query", cfdebtfigures: [180, 600, 30], probe: 1 } as unknown as CashFlowToDebtSpec)));
    lines.push(attempt("secret-name", () => cashFlowToDebt({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cashFlowToDebt({ name: "main", op: "status", password: "x" } as unknown as CashFlowToDebtSpec)));
    lines.push(attempt("unknown-field", () => cashFlowToDebt({ name: "main", op: "status", retries: 3 } as unknown as CashFlowToDebtSpec)));
    lines.push(`clean ${describe(cashFlowToDebt({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cashFlowToDebt({ name: "main", op: "configure", cfdebtfigures: [180, 600, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CashFlowToDebtSpec, CashFlowToDebtResult>("cashFlowToDebt", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CashFlowToDebtSpec, CashFlowToDebtResult>("cashFlowToDebt", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cfdebtfigures", () =>
      trap<CashFlowToDebtSpec, CashFlowToDebtResult>("cashFlowToDebt", { name: "other", op: "configure", cfdebtfigures: [] })));
    lines.push(`clean ${describe(cashFlowToDebt({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cashFlowToDebt({ name: "main", op: "configure", cfdebtfigures: [180, 600, 30] })));
    const g = gate({ question: "finish cash-flow-to-debt?" });
    const status = cashFlowToDebt({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
