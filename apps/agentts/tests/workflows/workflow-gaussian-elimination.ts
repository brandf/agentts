// gaussian-elimination trap test workflow (PM
// 2026-12-24i slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gaussianElimination,
  type GaussianEliminationResult,
  type GaussianEliminationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GaussianEliminationInput { mode: string; label: string }
export interface GaussianEliminationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GaussianEliminationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GaussianEliminationInput,
): GaussianEliminationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gaussianElimination({ name: "main", op: "configure", matrix: [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], rhs: [8, -11, -3] })));
    lines.push(describe(gaussianElimination({ name: "main", op: "query", probe: 2 })));
    lines.push(describe(gaussianElimination({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gaussianElimination({ name: "main", op: "configure", matrix: [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], rhs: [8, -11, -3] })));
    lines.push(attempt("bad-op", () => gaussianElimination({ name: "main", op: "peek" } as unknown as GaussianEliminationSpec)));
    lines.push(attempt("reconfigure", () => gaussianElimination({ name: "main", op: "configure", matrix: [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], rhs: [8, -11, -3] })));
    lines.push(attempt("query-before-configure", () => gaussianElimination({ name: "fresh", op: "query", probe: 2 })));
    lines.push(attempt("singular-matrix", () => gaussianElimination({ name: "other", op: "configure", matrix: [[1, 2], [2, 4]], rhs: [3, 6] })));
    lines.push(attempt("bad-matrix", () => gaussianElimination({ name: "other", op: "configure", matrix: [[1, 2], [3]], rhs: [3, 6] })));
    lines.push(attempt("bad-rhs", () => gaussianElimination({ name: "other", op: "configure", matrix: [[1, 0], [0, 1]], rhs: [3] })));
    lines.push(attempt("bad-probe", () => gaussianElimination({ name: "main", op: "query", probe: 0 })));
    lines.push(attempt("matrix-on-query", () => gaussianElimination({ name: "main", op: "query", matrix: [[1]], probe: 1 })));
    lines.push(attempt("secret-name", () => gaussianElimination({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gaussianElimination({ name: "main", op: "status", password: "x" } as unknown as GaussianEliminationSpec)));
    lines.push(attempt("unknown-field", () => gaussianElimination({ name: "main", op: "status", retries: 3 } as unknown as GaussianEliminationSpec)));
    lines.push(`clean ${describe(gaussianElimination({ name: "main", op: "query", probe: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gaussianElimination({ name: "main", op: "configure", matrix: [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], rhs: [8, -11, -3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GaussianEliminationSpec, GaussianEliminationResult>("gaussianElimination", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GaussianEliminationSpec, GaussianEliminationResult>("gaussianElimination", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-singular-matrix", () =>
      trap<GaussianEliminationSpec, GaussianEliminationResult>("gaussianElimination", { name: "other", op: "configure", matrix: [[1, 2], [2, 4]], rhs: [3, 6] })));
    lines.push(`clean ${describe(gaussianElimination({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gaussianElimination({ name: "main", op: "configure", matrix: [[2, 1, -1], [-3, -1, 2], [-2, 1, 2]], rhs: [8, -11, -3] })));
    const g = gate({ question: "finish gaussian-elimination?" });
    const status = gaussianElimination({ name: "main", op: "query", probe: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
