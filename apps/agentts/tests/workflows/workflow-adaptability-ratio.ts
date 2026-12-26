// adaptability-ratio trap test workflow (sequence 2026-12-25bc slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adaptabilityRatio,
  type AdaptabilityRatioResult,
  type AdaptabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdaptabilityRatioInput { mode: string; label: string }
export interface AdaptabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdaptabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdaptabilityRatioInput,
): AdaptabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adaptabilityRatio({ name: "main", op: "configure", adaptabilityfigures: [760, 1000, 620] })));
    lines.push(describe(adaptabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adaptabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adaptabilityRatio({ name: "main", op: "configure", adaptabilityfigures: [760, 1000, 620] })));
    lines.push(attempt("bad-op", () => adaptabilityRatio({ name: "main", op: "peek" } as unknown as AdaptabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => adaptabilityRatio({ name: "main", op: "configure", adaptabilityfigures: [760, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => adaptabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adaptabilityfigures", () => adaptabilityRatio({ name: "other", op: "configure", adaptabilityfigures: [] } as unknown as AdaptabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => adaptabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AdaptabilityRatioSpec)));
    lines.push(attempt("adaptabilityfigures-on-query", () => adaptabilityRatio({ name: "main", op: "query", adaptabilityfigures: [760, 1000, 620], probe: 1 } as unknown as AdaptabilityRatioSpec)));
    lines.push(attempt("secret-name", () => adaptabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adaptabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AdaptabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => adaptabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AdaptabilityRatioSpec)));
    lines.push(`clean ${describe(adaptabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adaptabilityRatio({ name: "main", op: "configure", adaptabilityfigures: [760, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdaptabilityRatioSpec, AdaptabilityRatioResult>("adaptabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdaptabilityRatioSpec, AdaptabilityRatioResult>("adaptabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-adaptabilityfigures", () =>
      trap<AdaptabilityRatioSpec, AdaptabilityRatioResult>("adaptabilityRatio", { name: "other", op: "configure", adaptabilityfigures: [] })));
    lines.push(`clean ${describe(adaptabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adaptabilityRatio({ name: "main", op: "configure", adaptabilityfigures: [760, 1000, 620] })));
    const g = gate({ question: "finish adaptability-ratio?" });
    const status = adaptabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
