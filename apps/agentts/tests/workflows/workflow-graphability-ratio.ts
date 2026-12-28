// graphability-ratio trap test workflow (sequence 2026-12-25cr slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  graphabilityRatio,
  type GraphabilityRatioResult,
  type GraphabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GraphabilityRatioInput { mode: string; label: string }
export interface GraphabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GraphabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GraphabilityRatioInput,
): GraphabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(graphabilityRatio({ name: "main", op: "configure", graphabilityfigures: [660, 1000, 410] })));
    lines.push(describe(graphabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(graphabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(graphabilityRatio({ name: "main", op: "configure", graphabilityfigures: [660, 1000, 410] })));
    lines.push(attempt("bad-op", () => graphabilityRatio({ name: "main", op: "peek" } as unknown as GraphabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => graphabilityRatio({ name: "main", op: "configure", graphabilityfigures: [660, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => graphabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-graphabilityfigures", () => graphabilityRatio({ name: "other", op: "configure", graphabilityfigures: [] } as unknown as GraphabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => graphabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GraphabilityRatioSpec)));
    lines.push(attempt("graphabilityfigures-on-query", () => graphabilityRatio({ name: "main", op: "query", graphabilityfigures: [660, 1000, 410], probe: 1 } as unknown as GraphabilityRatioSpec)));
    lines.push(attempt("secret-name", () => graphabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => graphabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GraphabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => graphabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GraphabilityRatioSpec)));
    lines.push(`clean ${describe(graphabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(graphabilityRatio({ name: "main", op: "configure", graphabilityfigures: [660, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GraphabilityRatioSpec, GraphabilityRatioResult>("graphabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GraphabilityRatioSpec, GraphabilityRatioResult>("graphabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-graphabilityfigures", () =>
      trap<GraphabilityRatioSpec, GraphabilityRatioResult>("graphabilityRatio", { name: "other", op: "configure", graphabilityfigures: [] })));
    lines.push(`clean ${describe(graphabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(graphabilityRatio({ name: "main", op: "configure", graphabilityfigures: [660, 1000, 410] })));
    const g = gate({ question: "finish graphability-ratio?" });
    const status = graphabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
