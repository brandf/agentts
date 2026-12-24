// matrix-chain trap test workflow (PM
// 2026-12-23q slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  matrixChain,
  type MatrixChainResult,
  type MatrixChainSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MatrixChainInput { mode: string; label: string }
export interface MatrixChainOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MatrixChainResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:matrices=${r.matrices.join(";") || "-"}:optima=${r.optima.join(";") || "-"}`;
}

export default function run(
  input: MatrixChainInput,
): MatrixChainOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "a", rows: 10, cols: 30 })));
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "b", rows: 30, cols: 5 })));
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "c", rows: 5, cols: 60 })));
    lines.push(describe(matrixChain({ name: "chain", op: "optimize" })));
    lines.push(describe(matrixChain({ name: "chain", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "a", rows: 10, cols: 30 })));
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "b", rows: 30, cols: 5 })));
    lines.push(attempt("bad-op", () => matrixChain({ name: "chain", op: "peek" } as unknown as MatrixChainSpec)));
    lines.push(attempt("duplicate-matrix", () => matrixChain({ name: "chain", op: "add-matrix", matrix: "a", rows: 5, cols: 5 })));
    lines.push(attempt("incompatible", () => matrixChain({ name: "chain", op: "add-matrix", matrix: "c", rows: 99, cols: 5 })));
    lines.push(describe(matrixChain({ name: "fresh", op: "add-matrix", matrix: "solo", rows: 10, cols: 10 })));
    lines.push(attempt("optimize-under-two", () => matrixChain({ name: "fresh", op: "optimize" })));
    lines.push(attempt("rows-on-optimize", () => matrixChain({ name: "chain", op: "optimize", rows: 10 })));
    lines.push(attempt("bad-dims", () => matrixChain({ name: "chain", op: "add-matrix", matrix: "z", rows: 0, cols: 5 })));
    lines.push(attempt("secret-name", () => matrixChain({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => matrixChain({ name: "chain", op: "status", password: "x" } as unknown as MatrixChainSpec)));
    lines.push(attempt("unknown-field", () => matrixChain({ name: "chain", op: "status", retries: 3 } as unknown as MatrixChainSpec)));
    lines.push(`clean ${describe(matrixChain({ name: "chain", op: "optimize" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "a", rows: 10, cols: 30 })));
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "b", rows: 30, cols: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MatrixChainSpec, MatrixChainResult>("matrixChain", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MatrixChainSpec, MatrixChainResult>("matrixChain", { name: "chain", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-rows-garbage", () =>
      trap<MatrixChainSpec, MatrixChainResult>("matrixChain", { name: "chain", op: "add-matrix", matrix: "c", rows: "x", cols: 60 })));
    lines.push(`clean ${describe(matrixChain({ name: "chain", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "a", rows: 10, cols: 30 })));
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "b", rows: 30, cols: 5 })));
    lines.push(describe(matrixChain({ name: "chain", op: "add-matrix", matrix: "c", rows: 5, cols: 60 })));
    const g = gate({ question: "finish matrix-chain?" });
    const status = matrixChain({ name: "chain", op: "optimize" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
