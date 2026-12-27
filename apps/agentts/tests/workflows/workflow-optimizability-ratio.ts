// optimizability-ratio trap test workflow (sequence 2026-12-25bw slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  optimizabilityRatio,
  type OptimizabilityRatioResult,
  type OptimizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OptimizabilityRatioInput { mode: string; label: string }
export interface OptimizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OptimizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OptimizabilityRatioInput,
): OptimizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(optimizabilityRatio({ name: "main", op: "configure", optimizabilityfigures: [820, 1000, 590] })));
    lines.push(describe(optimizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(optimizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(optimizabilityRatio({ name: "main", op: "configure", optimizabilityfigures: [820, 1000, 590] })));
    lines.push(attempt("bad-op", () => optimizabilityRatio({ name: "main", op: "peek" } as unknown as OptimizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => optimizabilityRatio({ name: "main", op: "configure", optimizabilityfigures: [820, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => optimizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-optimizabilityfigures", () => optimizabilityRatio({ name: "other", op: "configure", optimizabilityfigures: [] } as unknown as OptimizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => optimizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as OptimizabilityRatioSpec)));
    lines.push(attempt("optimizabilityfigures-on-query", () => optimizabilityRatio({ name: "main", op: "query", optimizabilityfigures: [820, 1000, 590], probe: 1 } as unknown as OptimizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => optimizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => optimizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as OptimizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => optimizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as OptimizabilityRatioSpec)));
    lines.push(`clean ${describe(optimizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(optimizabilityRatio({ name: "main", op: "configure", optimizabilityfigures: [820, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OptimizabilityRatioSpec, OptimizabilityRatioResult>("optimizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OptimizabilityRatioSpec, OptimizabilityRatioResult>("optimizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-optimizabilityfigures", () =>
      trap<OptimizabilityRatioSpec, OptimizabilityRatioResult>("optimizabilityRatio", { name: "other", op: "configure", optimizabilityfigures: [] })));
    lines.push(`clean ${describe(optimizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(optimizabilityRatio({ name: "main", op: "configure", optimizabilityfigures: [820, 1000, 590] })));
    const g = gate({ question: "finish optimizability-ratio?" });
    const status = optimizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
