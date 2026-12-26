// loan-to-deposit-ratio trap test workflow (sequence 2026-12-25al slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  loanToDepositRatio,
  type LoanToDepositRatioResult,
  type LoanToDepositRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LoanToDepositRatioInput { mode: string; label: string }
export interface LoanToDepositRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LoanToDepositRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LoanToDepositRatioInput,
): LoanToDepositRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(loanToDepositRatio({ name: "main", op: "configure", ldrfigures: [900, 1000, 100] })));
    lines.push(describe(loanToDepositRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(loanToDepositRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(loanToDepositRatio({ name: "main", op: "configure", ldrfigures: [900, 1000, 100] })));
    lines.push(attempt("bad-op", () => loanToDepositRatio({ name: "main", op: "peek" } as unknown as LoanToDepositRatioSpec)));
    lines.push(attempt("reconfigure", () => loanToDepositRatio({ name: "main", op: "configure", ldrfigures: [900, 1000, 100] })));
    lines.push(attempt("query-before-configure", () => loanToDepositRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ldrfigures", () => loanToDepositRatio({ name: "other", op: "configure", ldrfigures: [] } as unknown as LoanToDepositRatioSpec)));
    lines.push(attempt("bad-probe", () => loanToDepositRatio({ name: "main", op: "query", probe: 0 } as unknown as LoanToDepositRatioSpec)));
    lines.push(attempt("ldrfigures-on-query", () => loanToDepositRatio({ name: "main", op: "query", ldrfigures: [900, 1000, 100], probe: 1 } as unknown as LoanToDepositRatioSpec)));
    lines.push(attempt("secret-name", () => loanToDepositRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => loanToDepositRatio({ name: "main", op: "status", password: "x" } as unknown as LoanToDepositRatioSpec)));
    lines.push(attempt("unknown-field", () => loanToDepositRatio({ name: "main", op: "status", retries: 3 } as unknown as LoanToDepositRatioSpec)));
    lines.push(`clean ${describe(loanToDepositRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(loanToDepositRatio({ name: "main", op: "configure", ldrfigures: [900, 1000, 100] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LoanToDepositRatioSpec, LoanToDepositRatioResult>("loanToDepositRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LoanToDepositRatioSpec, LoanToDepositRatioResult>("loanToDepositRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ldrfigures", () =>
      trap<LoanToDepositRatioSpec, LoanToDepositRatioResult>("loanToDepositRatio", { name: "other", op: "configure", ldrfigures: [] })));
    lines.push(`clean ${describe(loanToDepositRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(loanToDepositRatio({ name: "main", op: "configure", ldrfigures: [900, 1000, 100] })));
    const g = gate({ question: "finish loan-to-deposit-ratio?" });
    const status = loanToDepositRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
