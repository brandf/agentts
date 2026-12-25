// non-negative-matrix-factorization trap test workflow (PM
// 2026-12-24q slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nonNegativeMatrixFactorization,
  type NonNegativeMatrixFactorizationResult,
  type NonNegativeMatrixFactorizationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NonNegativeMatrixFactorizationInput { mode: string; label: string }
export interface NonNegativeMatrixFactorizationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NonNegativeMatrixFactorizationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NonNegativeMatrixFactorizationInput,
): NonNegativeMatrixFactorizationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nonNegativeMatrixFactorization({ name: "main", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 100 })));
    lines.push(describe(nonNegativeMatrixFactorization({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nonNegativeMatrixFactorization({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nonNegativeMatrixFactorization({ name: "main", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 100 })));
    lines.push(attempt("bad-op", () => nonNegativeMatrixFactorization({ name: "main", op: "peek" } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(attempt("reconfigure", () => nonNegativeMatrixFactorization({ name: "main", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 100 })));
    lines.push(attempt("query-before-configure", () => nonNegativeMatrixFactorization({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => nonNegativeMatrixFactorization({ name: "other", op: "configure", matrix: [[5, -1, 0], [4, 0, 2]], rank: 2, iterations: 100 } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(attempt("bad-rank", () => nonNegativeMatrixFactorization({ name: "other", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 0, iterations: 100 } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(attempt("bad-probe", () => nonNegativeMatrixFactorization({ name: "main", op: "query", probe: 0 } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(attempt("matrix-on-query", () => nonNegativeMatrixFactorization({ name: "main", op: "query", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], probe: 1 } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(attempt("secret-name", () => nonNegativeMatrixFactorization({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nonNegativeMatrixFactorization({ name: "main", op: "status", password: "x" } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(attempt("unknown-field", () => nonNegativeMatrixFactorization({ name: "main", op: "status", retries: 3 } as unknown as NonNegativeMatrixFactorizationSpec)));
    lines.push(`clean ${describe(nonNegativeMatrixFactorization({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nonNegativeMatrixFactorization({ name: "main", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<NonNegativeMatrixFactorizationSpec, NonNegativeMatrixFactorizationResult>("nonNegativeMatrixFactorization", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NonNegativeMatrixFactorizationSpec, NonNegativeMatrixFactorizationResult>("nonNegativeMatrixFactorization", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<NonNegativeMatrixFactorizationSpec, NonNegativeMatrixFactorizationResult>("nonNegativeMatrixFactorization", { name: "other", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 0 })));
    lines.push(`clean ${describe(nonNegativeMatrixFactorization({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nonNegativeMatrixFactorization({ name: "main", op: "configure", matrix: [[5, 3, 0], [4, 0, 2], [0, 4, 3], [1, 2, 5]], rank: 2, iterations: 100 })));
    const g = gate({ question: "finish non-negative-matrix-factorization?" });
    const status = nonNegativeMatrixFactorization({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
