// cash-reserve-ratio trap test workflow (sequence 2026-12-25ao slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cashReserveRatio,
  type CashReserveRatioResult,
  type CashReserveRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CashReserveRatioInput { mode: string; label: string }
export interface CashReserveRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CashReserveRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CashReserveRatioInput,
): CashReserveRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cashReserveRatio({ name: "main", op: "configure", crrfigures: [45, 1000, 200] })));
    lines.push(describe(cashReserveRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cashReserveRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cashReserveRatio({ name: "main", op: "configure", crrfigures: [45, 1000, 200] })));
    lines.push(attempt("bad-op", () => cashReserveRatio({ name: "main", op: "peek" } as unknown as CashReserveRatioSpec)));
    lines.push(attempt("reconfigure", () => cashReserveRatio({ name: "main", op: "configure", crrfigures: [45, 1000, 200] })));
    lines.push(attempt("query-before-configure", () => cashReserveRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-crrfigures", () => cashReserveRatio({ name: "other", op: "configure", crrfigures: [] } as unknown as CashReserveRatioSpec)));
    lines.push(attempt("bad-probe", () => cashReserveRatio({ name: "main", op: "query", probe: 0 } as unknown as CashReserveRatioSpec)));
    lines.push(attempt("crrfigures-on-query", () => cashReserveRatio({ name: "main", op: "query", crrfigures: [45, 1000, 200], probe: 1 } as unknown as CashReserveRatioSpec)));
    lines.push(attempt("secret-name", () => cashReserveRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cashReserveRatio({ name: "main", op: "status", password: "x" } as unknown as CashReserveRatioSpec)));
    lines.push(attempt("unknown-field", () => cashReserveRatio({ name: "main", op: "status", retries: 3 } as unknown as CashReserveRatioSpec)));
    lines.push(`clean ${describe(cashReserveRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cashReserveRatio({ name: "main", op: "configure", crrfigures: [45, 1000, 200] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CashReserveRatioSpec, CashReserveRatioResult>("cashReserveRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CashReserveRatioSpec, CashReserveRatioResult>("cashReserveRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-crrfigures", () =>
      trap<CashReserveRatioSpec, CashReserveRatioResult>("cashReserveRatio", { name: "other", op: "configure", crrfigures: [] })));
    lines.push(`clean ${describe(cashReserveRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cashReserveRatio({ name: "main", op: "configure", crrfigures: [45, 1000, 200] })));
    const g = gate({ question: "finish cash-reserve-ratio?" });
    const status = cashReserveRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
