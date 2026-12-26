// liquidity-coverage-ratio trap test workflow (sequence 2026-12-25al slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  liquidityCoverageRatio,
  type LiquidityCoverageRatioResult,
  type LiquidityCoverageRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LiquidityCoverageRatioInput { mode: string; label: string }
export interface LiquidityCoverageRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LiquidityCoverageRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LiquidityCoverageRatioInput,
): LiquidityCoverageRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(liquidityCoverageRatio({ name: "main", op: "configure", lcrfigures: [150, 100, 50] })));
    lines.push(describe(liquidityCoverageRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(liquidityCoverageRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(liquidityCoverageRatio({ name: "main", op: "configure", lcrfigures: [150, 100, 50] })));
    lines.push(attempt("bad-op", () => liquidityCoverageRatio({ name: "main", op: "peek" } as unknown as LiquidityCoverageRatioSpec)));
    lines.push(attempt("reconfigure", () => liquidityCoverageRatio({ name: "main", op: "configure", lcrfigures: [150, 100, 50] })));
    lines.push(attempt("query-before-configure", () => liquidityCoverageRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-lcrfigures", () => liquidityCoverageRatio({ name: "other", op: "configure", lcrfigures: [] } as unknown as LiquidityCoverageRatioSpec)));
    lines.push(attempt("bad-probe", () => liquidityCoverageRatio({ name: "main", op: "query", probe: 0 } as unknown as LiquidityCoverageRatioSpec)));
    lines.push(attempt("lcrfigures-on-query", () => liquidityCoverageRatio({ name: "main", op: "query", lcrfigures: [150, 100, 50], probe: 1 } as unknown as LiquidityCoverageRatioSpec)));
    lines.push(attempt("secret-name", () => liquidityCoverageRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => liquidityCoverageRatio({ name: "main", op: "status", password: "x" } as unknown as LiquidityCoverageRatioSpec)));
    lines.push(attempt("unknown-field", () => liquidityCoverageRatio({ name: "main", op: "status", retries: 3 } as unknown as LiquidityCoverageRatioSpec)));
    lines.push(`clean ${describe(liquidityCoverageRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(liquidityCoverageRatio({ name: "main", op: "configure", lcrfigures: [150, 100, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LiquidityCoverageRatioSpec, LiquidityCoverageRatioResult>("liquidityCoverageRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LiquidityCoverageRatioSpec, LiquidityCoverageRatioResult>("liquidityCoverageRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lcrfigures", () =>
      trap<LiquidityCoverageRatioSpec, LiquidityCoverageRatioResult>("liquidityCoverageRatio", { name: "other", op: "configure", lcrfigures: [] })));
    lines.push(`clean ${describe(liquidityCoverageRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(liquidityCoverageRatio({ name: "main", op: "configure", lcrfigures: [150, 100, 50] })));
    const g = gate({ question: "finish liquidity-coverage-ratio?" });
    const status = liquidityCoverageRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
