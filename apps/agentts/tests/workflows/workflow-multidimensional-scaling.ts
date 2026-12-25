// multidimensional-scaling trap test workflow (PM
// 2026-12-24s slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  multidimensionalScaling,
  type MultidimensionalScalingResult,
  type MultidimensionalScalingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MultidimensionalScalingInput { mode: string; label: string }
export interface MultidimensionalScalingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MultidimensionalScalingResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MultidimensionalScalingInput,
): MultidimensionalScalingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(multidimensionalScaling({ name: "main", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 2 })));
    lines.push(describe(multidimensionalScaling({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(multidimensionalScaling({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(multidimensionalScaling({ name: "main", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 2 })));
    lines.push(attempt("bad-op", () => multidimensionalScaling({ name: "main", op: "peek" } as unknown as MultidimensionalScalingSpec)));
    lines.push(attempt("reconfigure", () => multidimensionalScaling({ name: "main", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 2 })));
    lines.push(attempt("query-before-configure", () => multidimensionalScaling({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => multidimensionalScaling({ name: "other", op: "configure", points: [[0, 0, 0], [1, 0]], dimensions: 2 } as unknown as MultidimensionalScalingSpec)));
    lines.push(attempt("bad-dimensions", () => multidimensionalScaling({ name: "other", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 0 } as unknown as MultidimensionalScalingSpec)));
    lines.push(attempt("bad-probe", () => multidimensionalScaling({ name: "main", op: "query", probe: 0 } as unknown as MultidimensionalScalingSpec)));
    lines.push(attempt("points-on-query", () => multidimensionalScaling({ name: "main", op: "query", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], probe: 1 } as unknown as MultidimensionalScalingSpec)));
    lines.push(attempt("secret-name", () => multidimensionalScaling({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => multidimensionalScaling({ name: "main", op: "status", password: "x" } as unknown as MultidimensionalScalingSpec)));
    lines.push(attempt("unknown-field", () => multidimensionalScaling({ name: "main", op: "status", retries: 3 } as unknown as MultidimensionalScalingSpec)));
    lines.push(`clean ${describe(multidimensionalScaling({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(multidimensionalScaling({ name: "main", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MultidimensionalScalingSpec, MultidimensionalScalingResult>("multidimensionalScaling", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MultidimensionalScalingSpec, MultidimensionalScalingResult>("multidimensionalScaling", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dimensions", () =>
      trap<MultidimensionalScalingSpec, MultidimensionalScalingResult>("multidimensionalScaling", { name: "other", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 0 })));
    lines.push(`clean ${describe(multidimensionalScaling({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(multidimensionalScaling({ name: "main", op: "configure", points: [[0, 0, 0], [1, 0, 0.2], [0.2, 1.5, 0], [2, 2, 1], [3, 0.5, 0.5], [1.5, 3, 2]], dimensions: 2 })));
    const g = gate({ question: "finish multidimensional-scaling?" });
    const status = multidimensionalScaling({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
