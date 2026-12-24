// power-iteration trap test workflow (PM
// 2026-12-24j slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  powerIteration,
  type PowerIterationResult,
  type PowerIterationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PowerIterationInput { mode: string; label: string }
export interface PowerIterationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PowerIterationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PowerIterationInput,
): PowerIterationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(powerIteration({ name: "main", op: "configure", matrix: [[4, 1], [2, 3]], iterations: 50 })));
    lines.push(describe(powerIteration({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(powerIteration({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(powerIteration({ name: "main", op: "configure", matrix: [[4, 1], [2, 3]], iterations: 50 })));
    lines.push(attempt("bad-op", () => powerIteration({ name: "main", op: "peek" } as unknown as PowerIterationSpec)));
    lines.push(attempt("reconfigure", () => powerIteration({ name: "main", op: "configure", matrix: [[4, 1], [2, 3]], iterations: 50 })));
    lines.push(attempt("query-before-configure", () => powerIteration({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => powerIteration({ name: "other", op: "configure", matrix: [[1, 2], [3]], iterations: 50 } as unknown as PowerIterationSpec)));
    lines.push(attempt("zero-matrix", () => powerIteration({ name: "other", op: "configure", matrix: [[0, 0], [0, 0]], iterations: 50 } as unknown as PowerIterationSpec)));
    lines.push(attempt("bad-iterations", () => powerIteration({ name: "other", op: "configure", matrix: [[4, 1], [2, 3]], iterations: 0 } as unknown as PowerIterationSpec)));
    lines.push(attempt("bad-probe", () => powerIteration({ name: "main", op: "query", probe: 0 } as unknown as PowerIterationSpec)));
    lines.push(attempt("matrix-on-query", () => powerIteration({ name: "main", op: "query", matrix: [[4, 1], [2, 3]], probe: 1 } as unknown as PowerIterationSpec)));
    lines.push(attempt("secret-name", () => powerIteration({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => powerIteration({ name: "main", op: "status", password: "x" } as unknown as PowerIterationSpec)));
    lines.push(attempt("unknown-field", () => powerIteration({ name: "main", op: "status", retries: 3 } as unknown as PowerIterationSpec)));
    lines.push(`clean ${describe(powerIteration({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(powerIteration({ name: "main", op: "configure", matrix: [[4, 1], [2, 3]], iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PowerIterationSpec, PowerIterationResult>("powerIteration", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PowerIterationSpec, PowerIterationResult>("powerIteration", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<PowerIterationSpec, PowerIterationResult>("powerIteration", { name: "other", op: "configure", matrix: [[4, 1], [2, 3]], iterations: -1 })));
    lines.push(`clean ${describe(powerIteration({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(powerIteration({ name: "main", op: "configure", matrix: [[4, 1], [2, 3]], iterations: 50 })));
    const g = gate({ question: "finish power-iteration?" });
    const status = powerIteration({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
