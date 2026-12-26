// dividend-payout trap test workflow (sequence 2026-12-25ae slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dividendPayout,
  type DividendPayoutResult,
  type DividendPayoutSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DividendPayoutInput { mode: string; label: string }
export interface DividendPayoutOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DividendPayoutResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DividendPayoutInput,
): DividendPayoutOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dividendPayout({ name: "main", op: "configure", dividendpolicy: [36, 90, 54] })));
    lines.push(describe(dividendPayout({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dividendPayout({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dividendPayout({ name: "main", op: "configure", dividendpolicy: [36, 90, 54] })));
    lines.push(attempt("bad-op", () => dividendPayout({ name: "main", op: "peek" } as unknown as DividendPayoutSpec)));
    lines.push(attempt("reconfigure", () => dividendPayout({ name: "main", op: "configure", dividendpolicy: [36, 90, 54] })));
    lines.push(attempt("query-before-configure", () => dividendPayout({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dividendpolicy", () => dividendPayout({ name: "other", op: "configure", dividendpolicy: [] } as unknown as DividendPayoutSpec)));
    lines.push(attempt("bad-probe", () => dividendPayout({ name: "main", op: "query", probe: 0 } as unknown as DividendPayoutSpec)));
    lines.push(attempt("dividendpolicy-on-query", () => dividendPayout({ name: "main", op: "query", dividendpolicy: [36, 90, 54], probe: 1 } as unknown as DividendPayoutSpec)));
    lines.push(attempt("secret-name", () => dividendPayout({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dividendPayout({ name: "main", op: "status", password: "x" } as unknown as DividendPayoutSpec)));
    lines.push(attempt("unknown-field", () => dividendPayout({ name: "main", op: "status", retries: 3 } as unknown as DividendPayoutSpec)));
    lines.push(`clean ${describe(dividendPayout({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dividendPayout({ name: "main", op: "configure", dividendpolicy: [36, 90, 54] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DividendPayoutSpec, DividendPayoutResult>("dividendPayout", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DividendPayoutSpec, DividendPayoutResult>("dividendPayout", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dividendpolicy", () =>
      trap<DividendPayoutSpec, DividendPayoutResult>("dividendPayout", { name: "other", op: "configure", dividendpolicy: [] })));
    lines.push(`clean ${describe(dividendPayout({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dividendPayout({ name: "main", op: "configure", dividendpolicy: [36, 90, 54] })));
    const g = gate({ question: "finish dividend-payout?" });
    const status = dividendPayout({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
