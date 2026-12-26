// investment-deposit-ratio trap test workflow (sequence 2026-12-25ao slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  investmentDepositRatio,
  type InvestmentDepositRatioResult,
  type InvestmentDepositRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InvestmentDepositRatioInput { mode: string; label: string }
export interface InvestmentDepositRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InvestmentDepositRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InvestmentDepositRatioInput,
): InvestmentDepositRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(investmentDepositRatio({ name: "main", op: "configure", invdepfigures: [300, 1000, 120] })));
    lines.push(describe(investmentDepositRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(investmentDepositRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(investmentDepositRatio({ name: "main", op: "configure", invdepfigures: [300, 1000, 120] })));
    lines.push(attempt("bad-op", () => investmentDepositRatio({ name: "main", op: "peek" } as unknown as InvestmentDepositRatioSpec)));
    lines.push(attempt("reconfigure", () => investmentDepositRatio({ name: "main", op: "configure", invdepfigures: [300, 1000, 120] })));
    lines.push(attempt("query-before-configure", () => investmentDepositRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-invdepfigures", () => investmentDepositRatio({ name: "other", op: "configure", invdepfigures: [] } as unknown as InvestmentDepositRatioSpec)));
    lines.push(attempt("bad-probe", () => investmentDepositRatio({ name: "main", op: "query", probe: 0 } as unknown as InvestmentDepositRatioSpec)));
    lines.push(attempt("invdepfigures-on-query", () => investmentDepositRatio({ name: "main", op: "query", invdepfigures: [300, 1000, 120], probe: 1 } as unknown as InvestmentDepositRatioSpec)));
    lines.push(attempt("secret-name", () => investmentDepositRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => investmentDepositRatio({ name: "main", op: "status", password: "x" } as unknown as InvestmentDepositRatioSpec)));
    lines.push(attempt("unknown-field", () => investmentDepositRatio({ name: "main", op: "status", retries: 3 } as unknown as InvestmentDepositRatioSpec)));
    lines.push(`clean ${describe(investmentDepositRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(investmentDepositRatio({ name: "main", op: "configure", invdepfigures: [300, 1000, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InvestmentDepositRatioSpec, InvestmentDepositRatioResult>("investmentDepositRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InvestmentDepositRatioSpec, InvestmentDepositRatioResult>("investmentDepositRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-invdepfigures", () =>
      trap<InvestmentDepositRatioSpec, InvestmentDepositRatioResult>("investmentDepositRatio", { name: "other", op: "configure", invdepfigures: [] })));
    lines.push(`clean ${describe(investmentDepositRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(investmentDepositRatio({ name: "main", op: "configure", invdepfigures: [300, 1000, 120] })));
    const g = gate({ question: "finish investment-deposit-ratio?" });
    const status = investmentDepositRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
