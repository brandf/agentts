// adam-optimizer trap test workflow (PM
// 2026-12-24k slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adamOptimizer,
  type AdamOptimizerResult,
  type AdamOptimizerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdamOptimizerInput { mode: string; label: string }
export interface AdamOptimizerOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdamOptimizerResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdamOptimizerInput,
): AdamOptimizerOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adamOptimizer({ name: "main", op: "configure", initial: [0, 0], target: [1, -2], learningRate: 0.1, iterations: 50 })));
    lines.push(describe(adamOptimizer({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adamOptimizer({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adamOptimizer({ name: "main", op: "configure", initial: [0, 0], target: [1, -2], learningRate: 0.1, iterations: 50 })));
    lines.push(attempt("bad-op", () => adamOptimizer({ name: "main", op: "peek" } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("reconfigure", () => adamOptimizer({ name: "main", op: "configure", initial: [0, 0], target: [1, -2], learningRate: 0.1, iterations: 50 })));
    lines.push(attempt("query-before-configure", () => adamOptimizer({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-initial", () => adamOptimizer({ name: "other", op: "configure", initial: [], target: [1], learningRate: 0.1, iterations: 50 } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("bad-target", () => adamOptimizer({ name: "other", op: "configure", initial: [0, 0], target: [1], learningRate: 0.1, iterations: 50 } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("bad-learning-rate", () => adamOptimizer({ name: "other", op: "configure", initial: [0], target: [1], learningRate: 0, iterations: 50 } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("bad-iterations", () => adamOptimizer({ name: "other", op: "configure", initial: [0], target: [1], learningRate: 0.1, iterations: 0 } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("bad-probe", () => adamOptimizer({ name: "main", op: "query", probe: 0 } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("initial-on-query", () => adamOptimizer({ name: "main", op: "query", initial: [0, 0], probe: 1 } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("secret-name", () => adamOptimizer({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adamOptimizer({ name: "main", op: "status", password: "x" } as unknown as AdamOptimizerSpec)));
    lines.push(attempt("unknown-field", () => adamOptimizer({ name: "main", op: "status", retries: 3 } as unknown as AdamOptimizerSpec)));
    lines.push(`clean ${describe(adamOptimizer({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adamOptimizer({ name: "main", op: "configure", initial: [0, 0], target: [1, -2], learningRate: 0.1, iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdamOptimizerSpec, AdamOptimizerResult>("adamOptimizer", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdamOptimizerSpec, AdamOptimizerResult>("adamOptimizer", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<AdamOptimizerSpec, AdamOptimizerResult>("adamOptimizer", { name: "other", op: "configure", initial: [0], target: [1], learningRate: 0.1, iterations: 0 })));
    lines.push(`clean ${describe(adamOptimizer({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adamOptimizer({ name: "main", op: "configure", initial: [0, 0], target: [1, -2], learningRate: 0.1, iterations: 50 })));
    const g = gate({ question: "finish adam-optimizer?" });
    const status = adamOptimizer({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
