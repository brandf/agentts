// statutory-liquidity-ratio trap test workflow (sequence 2026-12-25ao slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  statutoryLiquidityRatio,
  type StatutoryLiquidityRatioResult,
  type StatutoryLiquidityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StatutoryLiquidityRatioInput { mode: string; label: string }
export interface StatutoryLiquidityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StatutoryLiquidityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StatutoryLiquidityRatioInput,
): StatutoryLiquidityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(statutoryLiquidityRatio({ name: "main", op: "configure", slrfigures: [180, 1000, 60] })));
    lines.push(describe(statutoryLiquidityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(statutoryLiquidityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(statutoryLiquidityRatio({ name: "main", op: "configure", slrfigures: [180, 1000, 60] })));
    lines.push(attempt("bad-op", () => statutoryLiquidityRatio({ name: "main", op: "peek" } as unknown as StatutoryLiquidityRatioSpec)));
    lines.push(attempt("reconfigure", () => statutoryLiquidityRatio({ name: "main", op: "configure", slrfigures: [180, 1000, 60] })));
    lines.push(attempt("query-before-configure", () => statutoryLiquidityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-slrfigures", () => statutoryLiquidityRatio({ name: "other", op: "configure", slrfigures: [] } as unknown as StatutoryLiquidityRatioSpec)));
    lines.push(attempt("bad-probe", () => statutoryLiquidityRatio({ name: "main", op: "query", probe: 0 } as unknown as StatutoryLiquidityRatioSpec)));
    lines.push(attempt("slrfigures-on-query", () => statutoryLiquidityRatio({ name: "main", op: "query", slrfigures: [180, 1000, 60], probe: 1 } as unknown as StatutoryLiquidityRatioSpec)));
    lines.push(attempt("secret-name", () => statutoryLiquidityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => statutoryLiquidityRatio({ name: "main", op: "status", password: "x" } as unknown as StatutoryLiquidityRatioSpec)));
    lines.push(attempt("unknown-field", () => statutoryLiquidityRatio({ name: "main", op: "status", retries: 3 } as unknown as StatutoryLiquidityRatioSpec)));
    lines.push(`clean ${describe(statutoryLiquidityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(statutoryLiquidityRatio({ name: "main", op: "configure", slrfigures: [180, 1000, 60] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StatutoryLiquidityRatioSpec, StatutoryLiquidityRatioResult>("statutoryLiquidityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StatutoryLiquidityRatioSpec, StatutoryLiquidityRatioResult>("statutoryLiquidityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-slrfigures", () =>
      trap<StatutoryLiquidityRatioSpec, StatutoryLiquidityRatioResult>("statutoryLiquidityRatio", { name: "other", op: "configure", slrfigures: [] })));
    lines.push(`clean ${describe(statutoryLiquidityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(statutoryLiquidityRatio({ name: "main", op: "configure", slrfigures: [180, 1000, 60] })));
    const g = gate({ question: "finish statutory-liquidity-ratio?" });
    const status = statutoryLiquidityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
