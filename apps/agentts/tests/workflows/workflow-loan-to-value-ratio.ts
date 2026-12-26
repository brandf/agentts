// loan-to-value-ratio trap test workflow (sequence 2026-12-25al slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  loanToValueRatio,
  type LoanToValueRatioResult,
  type LoanToValueRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LoanToValueRatioInput { mode: string; label: string }
export interface LoanToValueRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LoanToValueRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LoanToValueRatioInput,
): LoanToValueRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(loanToValueRatio({ name: "main", op: "configure", ltvfigures: [800, 1000, 200] })));
    lines.push(describe(loanToValueRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(loanToValueRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(loanToValueRatio({ name: "main", op: "configure", ltvfigures: [800, 1000, 200] })));
    lines.push(attempt("bad-op", () => loanToValueRatio({ name: "main", op: "peek" } as unknown as LoanToValueRatioSpec)));
    lines.push(attempt("reconfigure", () => loanToValueRatio({ name: "main", op: "configure", ltvfigures: [800, 1000, 200] })));
    lines.push(attempt("query-before-configure", () => loanToValueRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ltvfigures", () => loanToValueRatio({ name: "other", op: "configure", ltvfigures: [] } as unknown as LoanToValueRatioSpec)));
    lines.push(attempt("bad-probe", () => loanToValueRatio({ name: "main", op: "query", probe: 0 } as unknown as LoanToValueRatioSpec)));
    lines.push(attempt("ltvfigures-on-query", () => loanToValueRatio({ name: "main", op: "query", ltvfigures: [800, 1000, 200], probe: 1 } as unknown as LoanToValueRatioSpec)));
    lines.push(attempt("secret-name", () => loanToValueRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => loanToValueRatio({ name: "main", op: "status", password: "x" } as unknown as LoanToValueRatioSpec)));
    lines.push(attempt("unknown-field", () => loanToValueRatio({ name: "main", op: "status", retries: 3 } as unknown as LoanToValueRatioSpec)));
    lines.push(`clean ${describe(loanToValueRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(loanToValueRatio({ name: "main", op: "configure", ltvfigures: [800, 1000, 200] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LoanToValueRatioSpec, LoanToValueRatioResult>("loanToValueRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LoanToValueRatioSpec, LoanToValueRatioResult>("loanToValueRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ltvfigures", () =>
      trap<LoanToValueRatioSpec, LoanToValueRatioResult>("loanToValueRatio", { name: "other", op: "configure", ltvfigures: [] })));
    lines.push(`clean ${describe(loanToValueRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(loanToValueRatio({ name: "main", op: "configure", ltvfigures: [800, 1000, 200] })));
    const g = gate({ question: "finish loan-to-value-ratio?" });
    const status = loanToValueRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
