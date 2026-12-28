// conservationability-ratio trap test workflow (sequence 2026-12-25cx slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  conservationabilityRatio,
  type ConservationabilityRatioResult,
  type ConservationabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConservationabilityRatioInput { mode: string; label: string }
export interface ConservationabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConservationabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConservationabilityRatioInput,
): ConservationabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(conservationabilityRatio({ name: "main", op: "configure", conservationabilityfigures: [730, 1000, 390] })));
    lines.push(describe(conservationabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(conservationabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(conservationabilityRatio({ name: "main", op: "configure", conservationabilityfigures: [730, 1000, 390] })));
    lines.push(attempt("bad-op", () => conservationabilityRatio({ name: "main", op: "peek" } as unknown as ConservationabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => conservationabilityRatio({ name: "main", op: "configure", conservationabilityfigures: [730, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => conservationabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-conservationabilityfigures", () => conservationabilityRatio({ name: "other", op: "configure", conservationabilityfigures: [] } as unknown as ConservationabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => conservationabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ConservationabilityRatioSpec)));
    lines.push(attempt("conservationabilityfigures-on-query", () => conservationabilityRatio({ name: "main", op: "query", conservationabilityfigures: [730, 1000, 390], probe: 1 } as unknown as ConservationabilityRatioSpec)));
    lines.push(attempt("secret-name", () => conservationabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => conservationabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ConservationabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => conservationabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ConservationabilityRatioSpec)));
    lines.push(`clean ${describe(conservationabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(conservationabilityRatio({ name: "main", op: "configure", conservationabilityfigures: [730, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConservationabilityRatioSpec, ConservationabilityRatioResult>("conservationabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConservationabilityRatioSpec, ConservationabilityRatioResult>("conservationabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-conservationabilityfigures", () =>
      trap<ConservationabilityRatioSpec, ConservationabilityRatioResult>("conservationabilityRatio", { name: "other", op: "configure", conservationabilityfigures: [] })));
    lines.push(`clean ${describe(conservationabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(conservationabilityRatio({ name: "main", op: "configure", conservationabilityfigures: [730, 1000, 390] })));
    const g = gate({ question: "finish conservationability-ratio?" });
    const status = conservationabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
