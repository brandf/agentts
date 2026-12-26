// efficiency-ratio trap test workflow (sequence 2026-12-25am slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  efficiencyRatio,
  type EfficiencyRatioResult,
  type EfficiencyRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EfficiencyRatioInput { mode: string; label: string }
export interface EfficiencyRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EfficiencyRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EfficiencyRatioInput,
): EfficiencyRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(efficiencyRatio({ name: "main", op: "configure", efffigures: [550, 1000, 300] })));
    lines.push(describe(efficiencyRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(efficiencyRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(efficiencyRatio({ name: "main", op: "configure", efffigures: [550, 1000, 300] })));
    lines.push(attempt("bad-op", () => efficiencyRatio({ name: "main", op: "peek" } as unknown as EfficiencyRatioSpec)));
    lines.push(attempt("reconfigure", () => efficiencyRatio({ name: "main", op: "configure", efffigures: [550, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => efficiencyRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-efffigures", () => efficiencyRatio({ name: "other", op: "configure", efffigures: [] } as unknown as EfficiencyRatioSpec)));
    lines.push(attempt("bad-probe", () => efficiencyRatio({ name: "main", op: "query", probe: 0 } as unknown as EfficiencyRatioSpec)));
    lines.push(attempt("efffigures-on-query", () => efficiencyRatio({ name: "main", op: "query", efffigures: [550, 1000, 300], probe: 1 } as unknown as EfficiencyRatioSpec)));
    lines.push(attempt("secret-name", () => efficiencyRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => efficiencyRatio({ name: "main", op: "status", password: "x" } as unknown as EfficiencyRatioSpec)));
    lines.push(attempt("unknown-field", () => efficiencyRatio({ name: "main", op: "status", retries: 3 } as unknown as EfficiencyRatioSpec)));
    lines.push(`clean ${describe(efficiencyRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(efficiencyRatio({ name: "main", op: "configure", efffigures: [550, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EfficiencyRatioSpec, EfficiencyRatioResult>("efficiencyRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EfficiencyRatioSpec, EfficiencyRatioResult>("efficiencyRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-efffigures", () =>
      trap<EfficiencyRatioSpec, EfficiencyRatioResult>("efficiencyRatio", { name: "other", op: "configure", efffigures: [] })));
    lines.push(`clean ${describe(efficiencyRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(efficiencyRatio({ name: "main", op: "configure", efffigures: [550, 1000, 300] })));
    const g = gate({ question: "finish efficiency-ratio?" });
    const status = efficiencyRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
