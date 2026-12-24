// assignment trap test workflow (PM
// 2026-12-23r slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  assignment,
  type AssignmentResult,
  type AssignmentSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AssignmentInput { mode: string; label: string }
export interface AssignmentOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AssignmentResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:costs=${r.costs.join(";") || "-"}:assignments=${r.assignments.join(";") || "-"}`;
}

export default function run(
  input: AssignmentInput,
): AssignmentOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t1", cost: 4 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t2", cost: 1 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t3", cost: 3 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t1", cost: 2 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t2", cost: 0 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t3", cost: 5 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w3", task: "t1", cost: 3 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w3", task: "t2", cost: 2 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w3", task: "t3", cost: 2 })));
    lines.push(describe(assignment({ name: "crew", op: "assign" })));
    lines.push(describe(assignment({ name: "crew", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t1", cost: 1 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t2", cost: 5 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t1", cost: 5 })));
    lines.push(attempt("bad-op", () => assignment({ name: "crew", op: "peek" } as unknown as AssignmentSpec)));
    lines.push(attempt("duplicate-cell", () => assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t1", cost: 9 })));
    lines.push(attempt("assign-empty", () => assignment({ name: "fresh", op: "assign" })));
    lines.push(attempt("incomplete-matrix", () => assignment({ name: "crew", op: "assign" })));
    lines.push(attempt("cost-on-assign", () => assignment({ name: "crew", op: "assign", cost: 1 })));
    lines.push(attempt("bad-cost", () => assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t2", cost: -1 })));
    lines.push(attempt("secret-name", () => assignment({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => assignment({ name: "crew", op: "status", password: "x" } as unknown as AssignmentSpec)));
    lines.push(attempt("unknown-field", () => assignment({ name: "crew", op: "status", retries: 3 } as unknown as AssignmentSpec)));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t2", cost: 1 })));
    lines.push(`clean ${describe(assignment({ name: "crew", op: "assign" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t1", cost: 7 })));
    lines.push(attempt("direct-garbage", () =>
      trap<AssignmentSpec, AssignmentResult>("assignment", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AssignmentSpec, AssignmentResult>("assignment", { name: "crew", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-cost-garbage", () =>
      trap<AssignmentSpec, AssignmentResult>("assignment", { name: "crew", op: "add-cost", worker: "w1", task: "t2", cost: "cheap" })));
    lines.push(`clean ${describe(assignment({ name: "crew", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t1", cost: 4 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w1", task: "t2", cost: 1 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t1", cost: 2 })));
    lines.push(describe(assignment({ name: "crew", op: "add-cost", worker: "w2", task: "t2", cost: 3 })));
    const g = gate({ question: "finish assignment?" });
    const status = assignment({ name: "crew", op: "assign" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
