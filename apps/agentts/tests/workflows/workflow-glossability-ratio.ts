// glossability-ratio trap test workflow (sequence 2026-12-25ct slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  glossabilityRatio,
  type GlossabilityRatioResult,
  type GlossabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GlossabilityRatioInput { mode: string; label: string }
export interface GlossabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GlossabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GlossabilityRatioInput,
): GlossabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(glossabilityRatio({ name: "main", op: "configure", glossabilityfigures: [690, 1000, 410] })));
    lines.push(describe(glossabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(glossabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(glossabilityRatio({ name: "main", op: "configure", glossabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("bad-op", () => glossabilityRatio({ name: "main", op: "peek" } as unknown as GlossabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => glossabilityRatio({ name: "main", op: "configure", glossabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => glossabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-glossabilityfigures", () => glossabilityRatio({ name: "other", op: "configure", glossabilityfigures: [] } as unknown as GlossabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => glossabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GlossabilityRatioSpec)));
    lines.push(attempt("glossabilityfigures-on-query", () => glossabilityRatio({ name: "main", op: "query", glossabilityfigures: [690, 1000, 410], probe: 1 } as unknown as GlossabilityRatioSpec)));
    lines.push(attempt("secret-name", () => glossabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => glossabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GlossabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => glossabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GlossabilityRatioSpec)));
    lines.push(`clean ${describe(glossabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(glossabilityRatio({ name: "main", op: "configure", glossabilityfigures: [690, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GlossabilityRatioSpec, GlossabilityRatioResult>("glossabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GlossabilityRatioSpec, GlossabilityRatioResult>("glossabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-glossabilityfigures", () =>
      trap<GlossabilityRatioSpec, GlossabilityRatioResult>("glossabilityRatio", { name: "other", op: "configure", glossabilityfigures: [] })));
    lines.push(`clean ${describe(glossabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(glossabilityRatio({ name: "main", op: "configure", glossabilityfigures: [690, 1000, 410] })));
    const g = gate({ question: "finish glossability-ratio?" });
    const status = glossabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
