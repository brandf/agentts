// cost-to-income-ratio trap test workflow (sequence 2026-12-25al slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  costToIncomeRatio,
  type CostToIncomeRatioResult,
  type CostToIncomeRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CostToIncomeRatioInput { mode: string; label: string }
export interface CostToIncomeRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CostToIncomeRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CostToIncomeRatioInput,
): CostToIncomeRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(costToIncomeRatio({ name: "main", op: "configure", cirfigures: [600, 1000, 300] })));
    lines.push(describe(costToIncomeRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(costToIncomeRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(costToIncomeRatio({ name: "main", op: "configure", cirfigures: [600, 1000, 300] })));
    lines.push(attempt("bad-op", () => costToIncomeRatio({ name: "main", op: "peek" } as unknown as CostToIncomeRatioSpec)));
    lines.push(attempt("reconfigure", () => costToIncomeRatio({ name: "main", op: "configure", cirfigures: [600, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => costToIncomeRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cirfigures", () => costToIncomeRatio({ name: "other", op: "configure", cirfigures: [] } as unknown as CostToIncomeRatioSpec)));
    lines.push(attempt("bad-probe", () => costToIncomeRatio({ name: "main", op: "query", probe: 0 } as unknown as CostToIncomeRatioSpec)));
    lines.push(attempt("cirfigures-on-query", () => costToIncomeRatio({ name: "main", op: "query", cirfigures: [600, 1000, 300], probe: 1 } as unknown as CostToIncomeRatioSpec)));
    lines.push(attempt("secret-name", () => costToIncomeRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => costToIncomeRatio({ name: "main", op: "status", password: "x" } as unknown as CostToIncomeRatioSpec)));
    lines.push(attempt("unknown-field", () => costToIncomeRatio({ name: "main", op: "status", retries: 3 } as unknown as CostToIncomeRatioSpec)));
    lines.push(`clean ${describe(costToIncomeRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(costToIncomeRatio({ name: "main", op: "configure", cirfigures: [600, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CostToIncomeRatioSpec, CostToIncomeRatioResult>("costToIncomeRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CostToIncomeRatioSpec, CostToIncomeRatioResult>("costToIncomeRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cirfigures", () =>
      trap<CostToIncomeRatioSpec, CostToIncomeRatioResult>("costToIncomeRatio", { name: "other", op: "configure", cirfigures: [] })));
    lines.push(`clean ${describe(costToIncomeRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(costToIncomeRatio({ name: "main", op: "configure", cirfigures: [600, 1000, 300] })));
    const g = gate({ question: "finish cost-to-income-ratio?" });
    const status = costToIncomeRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
