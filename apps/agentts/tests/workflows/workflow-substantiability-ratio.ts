// substantiability-ratio trap test workflow (sequence 2026-12-25co slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  substantiabilityRatio,
  type SubstantiabilityRatioResult,
  type SubstantiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SubstantiabilityRatioInput { mode: string; label: string }
export interface SubstantiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SubstantiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SubstantiabilityRatioInput,
): SubstantiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(substantiabilityRatio({ name: "main", op: "configure", substantiabilityfigures: [690, 1000, 410] })));
    lines.push(describe(substantiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(substantiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(substantiabilityRatio({ name: "main", op: "configure", substantiabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("bad-op", () => substantiabilityRatio({ name: "main", op: "peek" } as unknown as SubstantiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => substantiabilityRatio({ name: "main", op: "configure", substantiabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => substantiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-substantiabilityfigures", () => substantiabilityRatio({ name: "other", op: "configure", substantiabilityfigures: [] } as unknown as SubstantiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => substantiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SubstantiabilityRatioSpec)));
    lines.push(attempt("substantiabilityfigures-on-query", () => substantiabilityRatio({ name: "main", op: "query", substantiabilityfigures: [690, 1000, 410], probe: 1 } as unknown as SubstantiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => substantiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => substantiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SubstantiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => substantiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SubstantiabilityRatioSpec)));
    lines.push(`clean ${describe(substantiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(substantiabilityRatio({ name: "main", op: "configure", substantiabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SubstantiabilityRatioSpec, SubstantiabilityRatioResult>("substantiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SubstantiabilityRatioSpec, SubstantiabilityRatioResult>("substantiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-substantiabilityfigures", () =>
      trap<SubstantiabilityRatioSpec, SubstantiabilityRatioResult>("substantiabilityRatio", { name: "other", op: "configure", substantiabilityfigures: [] })));
    lines.push(`clean ${describe(substantiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(substantiabilityRatio({ name: "main", op: "configure", substantiabilityfigures: [690, 1000, 410] })));
    const g = gate({ question: "finish substantiability-ratio?" });
    const status = substantiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
