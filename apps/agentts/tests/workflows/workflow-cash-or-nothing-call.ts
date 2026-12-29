// cash-or-nothing-call trap test workflow (sequence 2026-12-28 slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cashOrNothingCall,
  type CashOrNothingCallResult,
  type CashOrNothingCallSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CashOrNothingCallInput { mode: string; label: string }
export interface CashOrNothingCallOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CashOrNothingCallResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CashOrNothingCallInput,
): CashOrNothingCallOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cashOrNothingCall({ name: "main", op: "configure", cashfigures: [100, 100, 1, 0.05, 0.2, 10] })));
    lines.push(describe(cashOrNothingCall({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cashOrNothingCall({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cashOrNothingCall({ name: "main", op: "configure", cashfigures: [100, 100, 1, 0.05, 0.2, 10] })));
    lines.push(attempt("bad-op", () => cashOrNothingCall({ name: "main", op: "peek" } as unknown as CashOrNothingCallSpec)));
    lines.push(attempt("reconfigure", () => cashOrNothingCall({ name: "main", op: "configure", cashfigures: [100, 100, 1, 0.05, 0.2, 10] })));
    lines.push(attempt("query-before-configure", () => cashOrNothingCall({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cashfigures", () => cashOrNothingCall({ name: "other", op: "configure", cashfigures: [] } as unknown as CashOrNothingCallSpec)));
    lines.push(attempt("bad-probe", () => cashOrNothingCall({ name: "main", op: "query", probe: 0 } as unknown as CashOrNothingCallSpec)));
    lines.push(attempt("cashfigures-on-query", () => cashOrNothingCall({ name: "main", op: "query", cashfigures: [100, 100, 1, 0.05, 0.2, 10], probe: 1 } as unknown as CashOrNothingCallSpec)));
    lines.push(attempt("secret-name", () => cashOrNothingCall({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cashOrNothingCall({ name: "main", op: "status", password: "x" } as unknown as CashOrNothingCallSpec)));
    lines.push(attempt("unknown-field", () => cashOrNothingCall({ name: "main", op: "status", retries: 3 } as unknown as CashOrNothingCallSpec)));
    lines.push(`clean ${describe(cashOrNothingCall({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cashOrNothingCall({ name: "main", op: "configure", cashfigures: [100, 100, 1, 0.05, 0.2, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CashOrNothingCallSpec, CashOrNothingCallResult>("cashOrNothingCall", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CashOrNothingCallSpec, CashOrNothingCallResult>("cashOrNothingCall", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cashfigures", () =>
      trap<CashOrNothingCallSpec, CashOrNothingCallResult>("cashOrNothingCall", { name: "other", op: "configure", cashfigures: [] })));
    lines.push(`clean ${describe(cashOrNothingCall({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cashOrNothingCall({ name: "main", op: "configure", cashfigures: [100, 100, 1, 0.05, 0.2, 10] })));
    const g = gate({ question: "finish cash-or-nothing-call?" });
    const status = cashOrNothingCall({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
