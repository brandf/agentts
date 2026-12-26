// aggregability-ratio trap test workflow (sequence 2026-12-25bi slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  aggregabilityRatio,
  type AggregabilityRatioResult,
  type AggregabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AggregabilityRatioInput { mode: string; label: string }
export interface AggregabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AggregabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AggregabilityRatioInput,
): AggregabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(aggregabilityRatio({ name: "main", op: "configure", aggregabilityfigures: [690, 1000, 470] })));
    lines.push(describe(aggregabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(aggregabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(aggregabilityRatio({ name: "main", op: "configure", aggregabilityfigures: [690, 1000, 470] })));
    lines.push(attempt("bad-op", () => aggregabilityRatio({ name: "main", op: "peek" } as unknown as AggregabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => aggregabilityRatio({ name: "main", op: "configure", aggregabilityfigures: [690, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => aggregabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-aggregabilityfigures", () => aggregabilityRatio({ name: "other", op: "configure", aggregabilityfigures: [] } as unknown as AggregabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => aggregabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AggregabilityRatioSpec)));
    lines.push(attempt("aggregabilityfigures-on-query", () => aggregabilityRatio({ name: "main", op: "query", aggregabilityfigures: [690, 1000, 470], probe: 1 } as unknown as AggregabilityRatioSpec)));
    lines.push(attempt("secret-name", () => aggregabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => aggregabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AggregabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => aggregabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AggregabilityRatioSpec)));
    lines.push(`clean ${describe(aggregabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(aggregabilityRatio({ name: "main", op: "configure", aggregabilityfigures: [690, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AggregabilityRatioSpec, AggregabilityRatioResult>("aggregabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AggregabilityRatioSpec, AggregabilityRatioResult>("aggregabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-aggregabilityfigures", () =>
      trap<AggregabilityRatioSpec, AggregabilityRatioResult>("aggregabilityRatio", { name: "other", op: "configure", aggregabilityfigures: [] })));
    lines.push(`clean ${describe(aggregabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(aggregabilityRatio({ name: "main", op: "configure", aggregabilityfigures: [690, 1000, 470] })));
    const g = gate({ question: "finish aggregability-ratio?" });
    const status = aggregabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
