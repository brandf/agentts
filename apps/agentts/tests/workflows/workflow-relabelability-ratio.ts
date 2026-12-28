// relabelability-ratio trap test workflow (sequence 2026-12-25cy slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  relabelabilityRatio,
  type RelabelabilityRatioResult,
  type RelabelabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RelabelabilityRatioInput { mode: string; label: string }
export interface RelabelabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RelabelabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RelabelabilityRatioInput,
): RelabelabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(relabelabilityRatio({ name: "main", op: "configure", relabelabilityfigures: [690, 1000, 360] })));
    lines.push(describe(relabelabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(relabelabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(relabelabilityRatio({ name: "main", op: "configure", relabelabilityfigures: [690, 1000, 360] })));
    lines.push(attempt("bad-op", () => relabelabilityRatio({ name: "main", op: "peek" } as unknown as RelabelabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => relabelabilityRatio({ name: "main", op: "configure", relabelabilityfigures: [690, 1000, 360] })));
    lines.push(attempt("query-before-configure", () => relabelabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-relabelabilityfigures", () => relabelabilityRatio({ name: "other", op: "configure", relabelabilityfigures: [] } as unknown as RelabelabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => relabelabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RelabelabilityRatioSpec)));
    lines.push(attempt("relabelabilityfigures-on-query", () => relabelabilityRatio({ name: "main", op: "query", relabelabilityfigures: [690, 1000, 360], probe: 1 } as unknown as RelabelabilityRatioSpec)));
    lines.push(attempt("secret-name", () => relabelabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => relabelabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RelabelabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => relabelabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RelabelabilityRatioSpec)));
    lines.push(`clean ${describe(relabelabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(relabelabilityRatio({ name: "main", op: "configure", relabelabilityfigures: [690, 1000, 360] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RelabelabilityRatioSpec, RelabelabilityRatioResult>("relabelabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RelabelabilityRatioSpec, RelabelabilityRatioResult>("relabelabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-relabelabilityfigures", () =>
      trap<RelabelabilityRatioSpec, RelabelabilityRatioResult>("relabelabilityRatio", { name: "other", op: "configure", relabelabilityfigures: [] })));
    lines.push(`clean ${describe(relabelabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(relabelabilityRatio({ name: "main", op: "configure", relabelabilityfigures: [690, 1000, 360] })));
    const g = gate({ question: "finish relabelability-ratio?" });
    const status = relabelabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
