// sortability-ratio trap test workflow (sequence 2026-12-25bi slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sortabilityRatio,
  type SortabilityRatioResult,
  type SortabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SortabilityRatioInput { mode: string; label: string }
export interface SortabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SortabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SortabilityRatioInput,
): SortabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sortabilityRatio({ name: "main", op: "configure", sortabilityfigures: [870, 1000, 640] })));
    lines.push(describe(sortabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sortabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sortabilityRatio({ name: "main", op: "configure", sortabilityfigures: [870, 1000, 640] })));
    lines.push(attempt("bad-op", () => sortabilityRatio({ name: "main", op: "peek" } as unknown as SortabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sortabilityRatio({ name: "main", op: "configure", sortabilityfigures: [870, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => sortabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sortabilityfigures", () => sortabilityRatio({ name: "other", op: "configure", sortabilityfigures: [] } as unknown as SortabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sortabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SortabilityRatioSpec)));
    lines.push(attempt("sortabilityfigures-on-query", () => sortabilityRatio({ name: "main", op: "query", sortabilityfigures: [870, 1000, 640], probe: 1 } as unknown as SortabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sortabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sortabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SortabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sortabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SortabilityRatioSpec)));
    lines.push(`clean ${describe(sortabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sortabilityRatio({ name: "main", op: "configure", sortabilityfigures: [870, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SortabilityRatioSpec, SortabilityRatioResult>("sortabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SortabilityRatioSpec, SortabilityRatioResult>("sortabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sortabilityfigures", () =>
      trap<SortabilityRatioSpec, SortabilityRatioResult>("sortabilityRatio", { name: "other", op: "configure", sortabilityfigures: [] })));
    lines.push(`clean ${describe(sortabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sortabilityRatio({ name: "main", op: "configure", sortabilityfigures: [870, 1000, 640] })));
    const g = gate({ question: "finish sortability-ratio?" });
    const status = sortabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
