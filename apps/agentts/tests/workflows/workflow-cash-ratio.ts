// cash-ratio trap test workflow (sequence 2026-12-25ae slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cashRatio,
  type CashRatioResult,
  type CashRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CashRatioInput { mode: string; label: string }
export interface CashRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CashRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CashRatioInput,
): CashRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cashRatio({ name: "main", op: "configure", cashposition: [60, 120, 30] })));
    lines.push(describe(cashRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cashRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cashRatio({ name: "main", op: "configure", cashposition: [60, 120, 30] })));
    lines.push(attempt("bad-op", () => cashRatio({ name: "main", op: "peek" } as unknown as CashRatioSpec)));
    lines.push(attempt("reconfigure", () => cashRatio({ name: "main", op: "configure", cashposition: [60, 120, 30] })));
    lines.push(attempt("query-before-configure", () => cashRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cashposition", () => cashRatio({ name: "other", op: "configure", cashposition: [] } as unknown as CashRatioSpec)));
    lines.push(attempt("bad-probe", () => cashRatio({ name: "main", op: "query", probe: 0 } as unknown as CashRatioSpec)));
    lines.push(attempt("cashposition-on-query", () => cashRatio({ name: "main", op: "query", cashposition: [60, 120, 30], probe: 1 } as unknown as CashRatioSpec)));
    lines.push(attempt("secret-name", () => cashRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cashRatio({ name: "main", op: "status", password: "x" } as unknown as CashRatioSpec)));
    lines.push(attempt("unknown-field", () => cashRatio({ name: "main", op: "status", retries: 3 } as unknown as CashRatioSpec)));
    lines.push(`clean ${describe(cashRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cashRatio({ name: "main", op: "configure", cashposition: [60, 120, 30] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CashRatioSpec, CashRatioResult>("cashRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CashRatioSpec, CashRatioResult>("cashRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cashposition", () =>
      trap<CashRatioSpec, CashRatioResult>("cashRatio", { name: "other", op: "configure", cashposition: [] })));
    lines.push(`clean ${describe(cashRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cashRatio({ name: "main", op: "configure", cashposition: [60, 120, 30] })));
    const g = gate({ question: "finish cash-ratio?" });
    const status = cashRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
