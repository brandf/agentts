// loan-loss-reserve-ratio trap test workflow (sequence 2026-12-25an slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  loanLossReserveRatio,
  type LoanLossReserveRatioResult,
  type LoanLossReserveRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LoanLossReserveRatioInput { mode: string; label: string }
export interface LoanLossReserveRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LoanLossReserveRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LoanLossReserveRatioInput,
): LoanLossReserveRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(loanLossReserveRatio({ name: "main", op: "configure", llrfigures: [25, 1000, 40] })));
    lines.push(describe(loanLossReserveRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(loanLossReserveRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(loanLossReserveRatio({ name: "main", op: "configure", llrfigures: [25, 1000, 40] })));
    lines.push(attempt("bad-op", () => loanLossReserveRatio({ name: "main", op: "peek" } as unknown as LoanLossReserveRatioSpec)));
    lines.push(attempt("reconfigure", () => loanLossReserveRatio({ name: "main", op: "configure", llrfigures: [25, 1000, 40] })));
    lines.push(attempt("query-before-configure", () => loanLossReserveRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-llrfigures", () => loanLossReserveRatio({ name: "other", op: "configure", llrfigures: [] } as unknown as LoanLossReserveRatioSpec)));
    lines.push(attempt("bad-probe", () => loanLossReserveRatio({ name: "main", op: "query", probe: 0 } as unknown as LoanLossReserveRatioSpec)));
    lines.push(attempt("llrfigures-on-query", () => loanLossReserveRatio({ name: "main", op: "query", llrfigures: [25, 1000, 40], probe: 1 } as unknown as LoanLossReserveRatioSpec)));
    lines.push(attempt("secret-name", () => loanLossReserveRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => loanLossReserveRatio({ name: "main", op: "status", password: "x" } as unknown as LoanLossReserveRatioSpec)));
    lines.push(attempt("unknown-field", () => loanLossReserveRatio({ name: "main", op: "status", retries: 3 } as unknown as LoanLossReserveRatioSpec)));
    lines.push(`clean ${describe(loanLossReserveRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(loanLossReserveRatio({ name: "main", op: "configure", llrfigures: [25, 1000, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LoanLossReserveRatioSpec, LoanLossReserveRatioResult>("loanLossReserveRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LoanLossReserveRatioSpec, LoanLossReserveRatioResult>("loanLossReserveRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-llrfigures", () =>
      trap<LoanLossReserveRatioSpec, LoanLossReserveRatioResult>("loanLossReserveRatio", { name: "other", op: "configure", llrfigures: [] })));
    lines.push(`clean ${describe(loanLossReserveRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(loanLossReserveRatio({ name: "main", op: "configure", llrfigures: [25, 1000, 40] })));
    const g = gate({ question: "finish loan-loss-reserve-ratio?" });
    const status = loanLossReserveRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
