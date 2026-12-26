// filterability-ratio trap test workflow (sequence 2026-12-25bh slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  filterabilityRatio,
  type FilterabilityRatioResult,
  type FilterabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FilterabilityRatioInput { mode: string; label: string }
export interface FilterabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FilterabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FilterabilityRatioInput,
): FilterabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(filterabilityRatio({ name: "main", op: "configure", filterabilityfigures: [760, 1000, 540] })));
    lines.push(describe(filterabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(filterabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(filterabilityRatio({ name: "main", op: "configure", filterabilityfigures: [760, 1000, 540] })));
    lines.push(attempt("bad-op", () => filterabilityRatio({ name: "main", op: "peek" } as unknown as FilterabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => filterabilityRatio({ name: "main", op: "configure", filterabilityfigures: [760, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => filterabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-filterabilityfigures", () => filterabilityRatio({ name: "other", op: "configure", filterabilityfigures: [] } as unknown as FilterabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => filterabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FilterabilityRatioSpec)));
    lines.push(attempt("filterabilityfigures-on-query", () => filterabilityRatio({ name: "main", op: "query", filterabilityfigures: [760, 1000, 540], probe: 1 } as unknown as FilterabilityRatioSpec)));
    lines.push(attempt("secret-name", () => filterabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => filterabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FilterabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => filterabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FilterabilityRatioSpec)));
    lines.push(`clean ${describe(filterabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(filterabilityRatio({ name: "main", op: "configure", filterabilityfigures: [760, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FilterabilityRatioSpec, FilterabilityRatioResult>("filterabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FilterabilityRatioSpec, FilterabilityRatioResult>("filterabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-filterabilityfigures", () =>
      trap<FilterabilityRatioSpec, FilterabilityRatioResult>("filterabilityRatio", { name: "other", op: "configure", filterabilityfigures: [] })));
    lines.push(`clean ${describe(filterabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(filterabilityRatio({ name: "main", op: "configure", filterabilityfigures: [760, 1000, 540] })));
    const g = gate({ question: "finish filterability-ratio?" });
    const status = filterabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
