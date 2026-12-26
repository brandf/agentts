// investment-yield-ratio trap test workflow (sequence 2026-12-25as slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  investmentYieldRatio,
  type InvestmentYieldRatioResult,
  type InvestmentYieldRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InvestmentYieldRatioInput { mode: string; label: string }
export interface InvestmentYieldRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InvestmentYieldRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InvestmentYieldRatioInput,
): InvestmentYieldRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(investmentYieldRatio({ name: "main", op: "configure", investmentyieldfigures: [65, 1000, 40] })));
    lines.push(describe(investmentYieldRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(investmentYieldRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(investmentYieldRatio({ name: "main", op: "configure", investmentyieldfigures: [65, 1000, 40] })));
    lines.push(attempt("bad-op", () => investmentYieldRatio({ name: "main", op: "peek" } as unknown as InvestmentYieldRatioSpec)));
    lines.push(attempt("reconfigure", () => investmentYieldRatio({ name: "main", op: "configure", investmentyieldfigures: [65, 1000, 40] })));
    lines.push(attempt("query-before-configure", () => investmentYieldRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-investmentyieldfigures", () => investmentYieldRatio({ name: "other", op: "configure", investmentyieldfigures: [] } as unknown as InvestmentYieldRatioSpec)));
    lines.push(attempt("bad-probe", () => investmentYieldRatio({ name: "main", op: "query", probe: 0 } as unknown as InvestmentYieldRatioSpec)));
    lines.push(attempt("investmentyieldfigures-on-query", () => investmentYieldRatio({ name: "main", op: "query", investmentyieldfigures: [65, 1000, 40], probe: 1 } as unknown as InvestmentYieldRatioSpec)));
    lines.push(attempt("secret-name", () => investmentYieldRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => investmentYieldRatio({ name: "main", op: "status", password: "x" } as unknown as InvestmentYieldRatioSpec)));
    lines.push(attempt("unknown-field", () => investmentYieldRatio({ name: "main", op: "status", retries: 3 } as unknown as InvestmentYieldRatioSpec)));
    lines.push(`clean ${describe(investmentYieldRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(investmentYieldRatio({ name: "main", op: "configure", investmentyieldfigures: [65, 1000, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InvestmentYieldRatioSpec, InvestmentYieldRatioResult>("investmentYieldRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InvestmentYieldRatioSpec, InvestmentYieldRatioResult>("investmentYieldRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-investmentyieldfigures", () =>
      trap<InvestmentYieldRatioSpec, InvestmentYieldRatioResult>("investmentYieldRatio", { name: "other", op: "configure", investmentyieldfigures: [] })));
    lines.push(`clean ${describe(investmentYieldRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(investmentYieldRatio({ name: "main", op: "configure", investmentyieldfigures: [65, 1000, 40] })));
    const g = gate({ question: "finish investment-yield-ratio?" });
    const status = investmentYieldRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
