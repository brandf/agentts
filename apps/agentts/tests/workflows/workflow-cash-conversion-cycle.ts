// cash-conversion-cycle trap test workflow (sequence 2026-12-25ah slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cashConversionCycle,
  type CashConversionCycleResult,
  type CashConversionCycleSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CashConversionCycleInput { mode: string; label: string }
export interface CashConversionCycleOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CashConversionCycleResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CashConversionCycleInput,
): CashConversionCycleOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cashConversionCycle({ name: "main", op: "configure", cyclefigures: [45, 30, 15] })));
    lines.push(describe(cashConversionCycle({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cashConversionCycle({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cashConversionCycle({ name: "main", op: "configure", cyclefigures: [45, 30, 15] })));
    lines.push(attempt("bad-op", () => cashConversionCycle({ name: "main", op: "peek" } as unknown as CashConversionCycleSpec)));
    lines.push(attempt("reconfigure", () => cashConversionCycle({ name: "main", op: "configure", cyclefigures: [45, 30, 15] })));
    lines.push(attempt("query-before-configure", () => cashConversionCycle({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cyclefigures", () => cashConversionCycle({ name: "other", op: "configure", cyclefigures: [] } as unknown as CashConversionCycleSpec)));
    lines.push(attempt("bad-probe", () => cashConversionCycle({ name: "main", op: "query", probe: 0 } as unknown as CashConversionCycleSpec)));
    lines.push(attempt("cyclefigures-on-query", () => cashConversionCycle({ name: "main", op: "query", cyclefigures: [45, 30, 15], probe: 1 } as unknown as CashConversionCycleSpec)));
    lines.push(attempt("secret-name", () => cashConversionCycle({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cashConversionCycle({ name: "main", op: "status", password: "x" } as unknown as CashConversionCycleSpec)));
    lines.push(attempt("unknown-field", () => cashConversionCycle({ name: "main", op: "status", retries: 3 } as unknown as CashConversionCycleSpec)));
    lines.push(`clean ${describe(cashConversionCycle({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cashConversionCycle({ name: "main", op: "configure", cyclefigures: [45, 30, 15] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CashConversionCycleSpec, CashConversionCycleResult>("cashConversionCycle", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CashConversionCycleSpec, CashConversionCycleResult>("cashConversionCycle", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cyclefigures", () =>
      trap<CashConversionCycleSpec, CashConversionCycleResult>("cashConversionCycle", { name: "other", op: "configure", cyclefigures: [] })));
    lines.push(`clean ${describe(cashConversionCycle({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cashConversionCycle({ name: "main", op: "configure", cyclefigures: [45, 30, 15] })));
    const g = gate({ question: "finish cash-conversion-cycle?" });
    const status = cashConversionCycle({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
