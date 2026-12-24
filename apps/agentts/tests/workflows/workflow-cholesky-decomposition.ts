// cholesky-decomposition trap test workflow (PM
// 2026-12-24j slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  choleskyDecomposition,
  type CholeskyDecompositionResult,
  type CholeskyDecompositionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CholeskyDecompositionInput { mode: string; label: string }
export interface CholeskyDecompositionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CholeskyDecompositionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CholeskyDecompositionInput,
): CholeskyDecompositionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(choleskyDecomposition({ name: "main", op: "configure", matrix: [[4, 2], [2, 5]] })));
    lines.push(describe(choleskyDecomposition({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(choleskyDecomposition({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(choleskyDecomposition({ name: "main", op: "configure", matrix: [[4, 2], [2, 5]] })));
    lines.push(attempt("bad-op", () => choleskyDecomposition({ name: "main", op: "peek" } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("reconfigure", () => choleskyDecomposition({ name: "main", op: "configure", matrix: [[4, 2], [2, 5]] })));
    lines.push(attempt("query-before-configure", () => choleskyDecomposition({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => choleskyDecomposition({ name: "other", op: "configure", matrix: [[4, 2], [2]] } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("non-symmetric-matrix", () => choleskyDecomposition({ name: "other", op: "configure", matrix: [[4, 3], [2, 5]] } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("non-positive-definite", () => choleskyDecomposition({ name: "other", op: "configure", matrix: [[1, 2], [2, 1]] } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("bad-probe", () => choleskyDecomposition({ name: "main", op: "query", probe: 0 } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("matrix-on-query", () => choleskyDecomposition({ name: "main", op: "query", matrix: [[4, 2], [2, 5]], probe: 1 } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("secret-name", () => choleskyDecomposition({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => choleskyDecomposition({ name: "main", op: "status", password: "x" } as unknown as CholeskyDecompositionSpec)));
    lines.push(attempt("unknown-field", () => choleskyDecomposition({ name: "main", op: "status", retries: 3 } as unknown as CholeskyDecompositionSpec)));
    lines.push(`clean ${describe(choleskyDecomposition({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(choleskyDecomposition({ name: "main", op: "configure", matrix: [[4, 2], [2, 5]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CholeskyDecompositionSpec, CholeskyDecompositionResult>("choleskyDecomposition", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CholeskyDecompositionSpec, CholeskyDecompositionResult>("choleskyDecomposition", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-non-positive-definite", () =>
      trap<CholeskyDecompositionSpec, CholeskyDecompositionResult>("choleskyDecomposition", { name: "other", op: "configure", matrix: [[1, 2], [2, 1]] })));
    lines.push(`clean ${describe(choleskyDecomposition({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(choleskyDecomposition({ name: "main", op: "configure", matrix: [[4, 2], [2, 5]] })));
    const g = gate({ question: "finish cholesky-decomposition?" });
    const status = choleskyDecomposition({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
