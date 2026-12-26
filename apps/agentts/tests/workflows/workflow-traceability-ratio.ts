// traceability-ratio trap test workflow (sequence 2026-12-25bc slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  traceabilityRatio,
  type TraceabilityRatioResult,
  type TraceabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TraceabilityRatioInput { mode: string; label: string }
export interface TraceabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TraceabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TraceabilityRatioInput,
): TraceabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(traceabilityRatio({ name: "main", op: "configure", traceabilityfigures: [880, 1000, 770] })));
    lines.push(describe(traceabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(traceabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(traceabilityRatio({ name: "main", op: "configure", traceabilityfigures: [880, 1000, 770] })));
    lines.push(attempt("bad-op", () => traceabilityRatio({ name: "main", op: "peek" } as unknown as TraceabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => traceabilityRatio({ name: "main", op: "configure", traceabilityfigures: [880, 1000, 770] })));
    lines.push(attempt("query-before-configure", () => traceabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-traceabilityfigures", () => traceabilityRatio({ name: "other", op: "configure", traceabilityfigures: [] } as unknown as TraceabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => traceabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TraceabilityRatioSpec)));
    lines.push(attempt("traceabilityfigures-on-query", () => traceabilityRatio({ name: "main", op: "query", traceabilityfigures: [880, 1000, 770], probe: 1 } as unknown as TraceabilityRatioSpec)));
    lines.push(attempt("secret-name", () => traceabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => traceabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TraceabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => traceabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TraceabilityRatioSpec)));
    lines.push(`clean ${describe(traceabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(traceabilityRatio({ name: "main", op: "configure", traceabilityfigures: [880, 1000, 770] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TraceabilityRatioSpec, TraceabilityRatioResult>("traceabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TraceabilityRatioSpec, TraceabilityRatioResult>("traceabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-traceabilityfigures", () =>
      trap<TraceabilityRatioSpec, TraceabilityRatioResult>("traceabilityRatio", { name: "other", op: "configure", traceabilityfigures: [] })));
    lines.push(`clean ${describe(traceabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(traceabilityRatio({ name: "main", op: "configure", traceabilityfigures: [880, 1000, 770] })));
    const g = gate({ question: "finish traceability-ratio?" });
    const status = traceabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
