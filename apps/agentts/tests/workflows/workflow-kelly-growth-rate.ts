// kelly-growth-rate trap test workflow (sequence 2026-12-29e slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kellyGrowthRate,
  type KellyGrowthRateResult,
  type KellyGrowthRateSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KellyGrowthRateInput { mode: string; label: string }
export interface KellyGrowthRateOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KellyGrowthRateResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KellyGrowthRateInput,
): KellyGrowthRateOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kellyGrowthRate({ name: "main", op: "configure", kellygrowthfigures: [0.14, 0.04] })));
    lines.push(describe(kellyGrowthRate({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kellyGrowthRate({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kellyGrowthRate({ name: "main", op: "configure", kellygrowthfigures: [0.14, 0.04] })));
    lines.push(attempt("bad-op", () => kellyGrowthRate({ name: "main", op: "peek" } as unknown as KellyGrowthRateSpec)));
    lines.push(attempt("reconfigure", () => kellyGrowthRate({ name: "main", op: "configure", kellygrowthfigures: [0.14, 0.04] })));
    lines.push(attempt("query-before-configure", () => kellyGrowthRate({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-kellygrowthfigures", () => kellyGrowthRate({ name: "other", op: "configure", kellygrowthfigures: [] } as unknown as KellyGrowthRateSpec)));
    lines.push(attempt("bad-probe", () => kellyGrowthRate({ name: "main", op: "query", probe: 0 } as unknown as KellyGrowthRateSpec)));
    lines.push(attempt("kellygrowthfigures-on-query", () => kellyGrowthRate({ name: "main", op: "query", kellygrowthfigures: [0.14, 0.04], probe: 1 } as unknown as KellyGrowthRateSpec)));
    lines.push(attempt("secret-name", () => kellyGrowthRate({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kellyGrowthRate({ name: "main", op: "status", password: "x" } as unknown as KellyGrowthRateSpec)));
    lines.push(attempt("unknown-field", () => kellyGrowthRate({ name: "main", op: "status", retries: 3 } as unknown as KellyGrowthRateSpec)));
    lines.push(`clean ${describe(kellyGrowthRate({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kellyGrowthRate({ name: "main", op: "configure", kellygrowthfigures: [0.14, 0.04] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KellyGrowthRateSpec, KellyGrowthRateResult>("kellyGrowthRate", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KellyGrowthRateSpec, KellyGrowthRateResult>("kellyGrowthRate", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-kellygrowthfigures", () =>
      trap<KellyGrowthRateSpec, KellyGrowthRateResult>("kellyGrowthRate", { name: "other", op: "configure", kellygrowthfigures: [] })));
    lines.push(`clean ${describe(kellyGrowthRate({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kellyGrowthRate({ name: "main", op: "configure", kellygrowthfigures: [0.14, 0.04] })));
    const g = gate({ question: "finish kelly-growth-rate?" });
    const status = kellyGrowthRate({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
