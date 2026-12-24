// dpll-sat-solver trap test workflow (PM
// 2026-12-24l slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dpllSatSolver,
  type DpllSatSolverResult,
  type DpllSatSolverSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DpllSatSolverInput { mode: string; label: string }
export interface DpllSatSolverOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DpllSatSolverResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DpllSatSolverInput,
): DpllSatSolverOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dpllSatSolver({ name: "main", op: "configure", clauses: [[2, 1], [-2, -1], [-1, 3], [1]] })));
    lines.push(describe(dpllSatSolver({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dpllSatSolver({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dpllSatSolver({ name: "main", op: "configure", clauses: [[2, 1], [-2, -1], [-1, 3], [1]] })));
    lines.push(attempt("bad-op", () => dpllSatSolver({ name: "main", op: "peek" } as unknown as DpllSatSolverSpec)));
    lines.push(attempt("reconfigure", () => dpllSatSolver({ name: "main", op: "configure", clauses: [[2, 1], [-2, -1], [-1, 3], [1]] })));
    lines.push(attempt("query-before-configure", () => dpllSatSolver({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-clauses", () => dpllSatSolver({ name: "other", op: "configure", clauses: [[1, 0]] } as unknown as DpllSatSolverSpec)));
    lines.push(attempt("unsatisfiable-clauses", () => dpllSatSolver({ name: "other", op: "configure", clauses: [[1], [-1]] } as unknown as DpllSatSolverSpec)));
    lines.push(attempt("bad-probe", () => dpllSatSolver({ name: "main", op: "query", probe: 0 } as unknown as DpllSatSolverSpec)));
    lines.push(attempt("clauses-on-query", () => dpllSatSolver({ name: "main", op: "query", clauses: [[1]], probe: 1 } as unknown as DpllSatSolverSpec)));
    lines.push(attempt("secret-name", () => dpllSatSolver({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dpllSatSolver({ name: "main", op: "status", password: "x" } as unknown as DpllSatSolverSpec)));
    lines.push(attempt("unknown-field", () => dpllSatSolver({ name: "main", op: "status", retries: 3 } as unknown as DpllSatSolverSpec)));
    lines.push(`clean ${describe(dpllSatSolver({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dpllSatSolver({ name: "main", op: "configure", clauses: [[2, 1], [-2, -1], [-1, 3], [1]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DpllSatSolverSpec, DpllSatSolverResult>("dpllSatSolver", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DpllSatSolverSpec, DpllSatSolverResult>("dpllSatSolver", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-clauses", () =>
      trap<DpllSatSolverSpec, DpllSatSolverResult>("dpllSatSolver", { name: "other", op: "configure", clauses: [] })));
    lines.push(`clean ${describe(dpllSatSolver({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dpllSatSolver({ name: "main", op: "configure", clauses: [[2, 1], [-2, -1], [-1, 3], [1]] })));
    const g = gate({ question: "finish dpll-sat-solver?" });
    const status = dpllSatSolver({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
