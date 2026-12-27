// sparsifiability-ratio trap test workflow (sequence 2026-12-25bx slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sparsifiabilityRatio,
  type SparsifiabilityRatioResult,
  type SparsifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SparsifiabilityRatioInput { mode: string; label: string }
export interface SparsifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SparsifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SparsifiabilityRatioInput,
): SparsifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sparsifiabilityRatio({ name: "main", op: "configure", sparsifiabilityfigures: [550, 1000, 290] })));
    lines.push(describe(sparsifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sparsifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sparsifiabilityRatio({ name: "main", op: "configure", sparsifiabilityfigures: [550, 1000, 290] })));
    lines.push(attempt("bad-op", () => sparsifiabilityRatio({ name: "main", op: "peek" } as unknown as SparsifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sparsifiabilityRatio({ name: "main", op: "configure", sparsifiabilityfigures: [550, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => sparsifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sparsifiabilityfigures", () => sparsifiabilityRatio({ name: "other", op: "configure", sparsifiabilityfigures: [] } as unknown as SparsifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sparsifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SparsifiabilityRatioSpec)));
    lines.push(attempt("sparsifiabilityfigures-on-query", () => sparsifiabilityRatio({ name: "main", op: "query", sparsifiabilityfigures: [550, 1000, 290], probe: 1 } as unknown as SparsifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sparsifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sparsifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SparsifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sparsifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SparsifiabilityRatioSpec)));
    lines.push(`clean ${describe(sparsifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sparsifiabilityRatio({ name: "main", op: "configure", sparsifiabilityfigures: [550, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SparsifiabilityRatioSpec, SparsifiabilityRatioResult>("sparsifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SparsifiabilityRatioSpec, SparsifiabilityRatioResult>("sparsifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sparsifiabilityfigures", () =>
      trap<SparsifiabilityRatioSpec, SparsifiabilityRatioResult>("sparsifiabilityRatio", { name: "other", op: "configure", sparsifiabilityfigures: [] })));
    lines.push(`clean ${describe(sparsifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sparsifiabilityRatio({ name: "main", op: "configure", sparsifiabilityfigures: [550, 1000, 290] })));
    const g = gate({ question: "finish sparsifiability-ratio?" });
    const status = sparsifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
