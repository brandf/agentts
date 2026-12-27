// traversability-ratio trap test workflow (sequence 2026-12-25bu slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  traversabilityRatio,
  type TraversabilityRatioResult,
  type TraversabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TraversabilityRatioInput { mode: string; label: string }
export interface TraversabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TraversabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TraversabilityRatioInput,
): TraversabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(traversabilityRatio({ name: "main", op: "configure", traversabilityfigures: [760, 1000, 470] })));
    lines.push(describe(traversabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(traversabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(traversabilityRatio({ name: "main", op: "configure", traversabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("bad-op", () => traversabilityRatio({ name: "main", op: "peek" } as unknown as TraversabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => traversabilityRatio({ name: "main", op: "configure", traversabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => traversabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-traversabilityfigures", () => traversabilityRatio({ name: "other", op: "configure", traversabilityfigures: [] } as unknown as TraversabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => traversabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TraversabilityRatioSpec)));
    lines.push(attempt("traversabilityfigures-on-query", () => traversabilityRatio({ name: "main", op: "query", traversabilityfigures: [760, 1000, 470], probe: 1 } as unknown as TraversabilityRatioSpec)));
    lines.push(attempt("secret-name", () => traversabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => traversabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TraversabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => traversabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TraversabilityRatioSpec)));
    lines.push(`clean ${describe(traversabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(traversabilityRatio({ name: "main", op: "configure", traversabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TraversabilityRatioSpec, TraversabilityRatioResult>("traversabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TraversabilityRatioSpec, TraversabilityRatioResult>("traversabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-traversabilityfigures", () =>
      trap<TraversabilityRatioSpec, TraversabilityRatioResult>("traversabilityRatio", { name: "other", op: "configure", traversabilityfigures: [] })));
    lines.push(`clean ${describe(traversabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(traversabilityRatio({ name: "main", op: "configure", traversabilityfigures: [760, 1000, 470] })));
    const g = gate({ question: "finish traversability-ratio?" });
    const status = traversabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
