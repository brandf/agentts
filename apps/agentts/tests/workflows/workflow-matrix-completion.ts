// matrix-completion trap test workflow (PM 2026-12-24t slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  matrixCompletion,
  type MatrixCompletionResult,
  type MatrixCompletionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MatrixCompletionInput { mode: string; label: string }
export interface MatrixCompletionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MatrixCompletionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MatrixCompletionInput,
): MatrixCompletionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(matrixCompletion({ name: "main", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 })));
    lines.push(describe(matrixCompletion({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(matrixCompletion({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(matrixCompletion({ name: "main", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 })));
    lines.push(attempt("bad-op", () => matrixCompletion({ name: "main", op: "peek" } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("reconfigure", () => matrixCompletion({ name: "main", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 })));
    lines.push(attempt("query-before-configure", () => matrixCompletion({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ratings", () => matrixCompletion({ name: "other", op: "configure", ratings: [[5, 3], [4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("bad-rank", () => matrixCompletion({ name: "other", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 0, lambda: 0.1, iterations: 50, seed: 7 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("bad-lambda", () => matrixCompletion({ name: "other", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0, iterations: 50, seed: 7 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("bad-iterations", () => matrixCompletion({ name: "other", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 0, seed: 7 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("bad-seed", () => matrixCompletion({ name: "other", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: -1 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("bad-probe", () => matrixCompletion({ name: "main", op: "query", probe: 0 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("ratings-on-query", () => matrixCompletion({ name: "main", op: "query", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], probe: 1 } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("secret-name", () => matrixCompletion({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => matrixCompletion({ name: "main", op: "status", password: "x" } as unknown as MatrixCompletionSpec)));
    lines.push(attempt("unknown-field", () => matrixCompletion({ name: "main", op: "status", retries: 3 } as unknown as MatrixCompletionSpec)));
    lines.push(`clean ${describe(matrixCompletion({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(matrixCompletion({ name: "main", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MatrixCompletionSpec, MatrixCompletionResult>("matrixCompletion", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MatrixCompletionSpec, MatrixCompletionResult>("matrixCompletion", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<MatrixCompletionSpec, MatrixCompletionResult>("matrixCompletion", { name: "other", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: -1 })));
    lines.push(`clean ${describe(matrixCompletion({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(matrixCompletion({ name: "main", op: "configure", ratings: [[5, 3, 0, 1, 0], [4, 0, 4, 1, 0], [1, 1, 0, 5, 4], [0, 1, 5, 4, 4]], rank: 2, lambda: 0.1, iterations: 50, seed: 7 })));
    const g = gate({ question: "finish matrix-completion?" });
    const status = matrixCompletion({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
