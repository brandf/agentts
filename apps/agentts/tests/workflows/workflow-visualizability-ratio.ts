// visualizability-ratio trap test workflow (sequence 2026-12-25cr slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  visualizabilityRatio,
  type VisualizabilityRatioResult,
  type VisualizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VisualizabilityRatioInput { mode: string; label: string }
export interface VisualizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VisualizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VisualizabilityRatioInput,
): VisualizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(visualizabilityRatio({ name: "main", op: "configure", visualizabilityfigures: [880, 1000, 620] })));
    lines.push(describe(visualizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(visualizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(visualizabilityRatio({ name: "main", op: "configure", visualizabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("bad-op", () => visualizabilityRatio({ name: "main", op: "peek" } as unknown as VisualizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => visualizabilityRatio({ name: "main", op: "configure", visualizabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => visualizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-visualizabilityfigures", () => visualizabilityRatio({ name: "other", op: "configure", visualizabilityfigures: [] } as unknown as VisualizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => visualizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as VisualizabilityRatioSpec)));
    lines.push(attempt("visualizabilityfigures-on-query", () => visualizabilityRatio({ name: "main", op: "query", visualizabilityfigures: [880, 1000, 620], probe: 1 } as unknown as VisualizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => visualizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => visualizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as VisualizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => visualizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as VisualizabilityRatioSpec)));
    lines.push(`clean ${describe(visualizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(visualizabilityRatio({ name: "main", op: "configure", visualizabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VisualizabilityRatioSpec, VisualizabilityRatioResult>("visualizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VisualizabilityRatioSpec, VisualizabilityRatioResult>("visualizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-visualizabilityfigures", () =>
      trap<VisualizabilityRatioSpec, VisualizabilityRatioResult>("visualizabilityRatio", { name: "other", op: "configure", visualizabilityfigures: [] })));
    lines.push(`clean ${describe(visualizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(visualizabilityRatio({ name: "main", op: "configure", visualizabilityfigures: [880, 1000, 620] })));
    const g = gate({ question: "finish visualizability-ratio?" });
    const status = visualizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
