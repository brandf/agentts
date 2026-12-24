// conjugate-gradient trap test workflow (PM
// 2026-12-24j slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  conjugateGradient,
  type ConjugateGradientResult,
  type ConjugateGradientSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConjugateGradientInput { mode: string; label: string }
export interface ConjugateGradientOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConjugateGradientResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConjugateGradientInput,
): ConjugateGradientOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(conjugateGradient({ name: "main", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1, 2] })));
    lines.push(describe(conjugateGradient({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(conjugateGradient({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(conjugateGradient({ name: "main", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1, 2] })));
    lines.push(attempt("bad-op", () => conjugateGradient({ name: "main", op: "peek" } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("reconfigure", () => conjugateGradient({ name: "main", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1, 2] })));
    lines.push(attempt("query-before-configure", () => conjugateGradient({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => conjugateGradient({ name: "other", op: "configure", matrix: [[4, 1], [1]], rhs: [1, 2] } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("non-symmetric-matrix", () => conjugateGradient({ name: "other", op: "configure", matrix: [[4, 2], [1, 3]], rhs: [1, 2] } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("non-positive-definite", () => conjugateGradient({ name: "other", op: "configure", matrix: [[1, 2], [2, 1]], rhs: [1, 2] } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("bad-rhs", () => conjugateGradient({ name: "other", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1] } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("bad-probe", () => conjugateGradient({ name: "main", op: "query", probe: 0 } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("matrix-on-query", () => conjugateGradient({ name: "main", op: "query", matrix: [[4, 1], [1, 3]], probe: 1 } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("secret-name", () => conjugateGradient({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => conjugateGradient({ name: "main", op: "status", password: "x" } as unknown as ConjugateGradientSpec)));
    lines.push(attempt("unknown-field", () => conjugateGradient({ name: "main", op: "status", retries: 3 } as unknown as ConjugateGradientSpec)));
    lines.push(`clean ${describe(conjugateGradient({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(conjugateGradient({ name: "main", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1, 2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConjugateGradientSpec, ConjugateGradientResult>("conjugateGradient", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConjugateGradientSpec, ConjugateGradientResult>("conjugateGradient", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rhs", () =>
      trap<ConjugateGradientSpec, ConjugateGradientResult>("conjugateGradient", { name: "other", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1] })));
    lines.push(`clean ${describe(conjugateGradient({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(conjugateGradient({ name: "main", op: "configure", matrix: [[4, 1], [1, 3]], rhs: [1, 2] })));
    const g = gate({ question: "finish conjugate-gradient?" });
    const status = conjugateGradient({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
