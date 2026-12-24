// cross-validation trap test workflow (PM
// 2026-12-23x slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  crossValidation,
  type CrossValidationResult,
  type CrossValidationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CrossValidationInput { mode: string; label: string }
export interface CrossValidationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CrossValidationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CrossValidationInput,
): CrossValidationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e1", value: 2 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e2", value: 4 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e3", value: 6 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e4", value: 8 })));
    lines.push(describe(crossValidation({ name: "main", op: "evaluate", folds: 2 })));
    lines.push(describe(crossValidation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e1", value: 2 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e2", value: 4 })));
    lines.push(attempt("bad-op", () => crossValidation({ name: "main", op: "peek" } as unknown as CrossValidationSpec)));
    lines.push(attempt("duplicate-id", () => crossValidation({ name: "main", op: "add-example", id: "e1", value: 9 })));
    lines.push(attempt("evaluate-over-empty", () => crossValidation({ name: "fresh", op: "evaluate", folds: 2 })));
    lines.push(attempt("bad-folds", () => crossValidation({ name: "main", op: "evaluate", folds: 1 })));
    lines.push(attempt("folds-exceed", () => crossValidation({ name: "main", op: "evaluate", folds: 5 })));
    lines.push(attempt("bad-value", () => crossValidation({ name: "main", op: "add-example", id: "x1", value: "high" } as unknown as CrossValidationSpec)));
    lines.push(attempt("folds-on-add", () => crossValidation({ name: "main", op: "add-example", id: "x2", value: 1, folds: 2 })));
    lines.push(attempt("secret-name", () => crossValidation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => crossValidation({ name: "main", op: "status", password: "x" } as unknown as CrossValidationSpec)));
    lines.push(attempt("unknown-field", () => crossValidation({ name: "main", op: "status", retries: 3 } as unknown as CrossValidationSpec)));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e3", value: 6 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e4", value: 8 })));
    lines.push(`clean ${describe(crossValidation({ name: "main", op: "evaluate", folds: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e1", value: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CrossValidationSpec, CrossValidationResult>("crossValidation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CrossValidationSpec, CrossValidationResult>("crossValidation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-value", () =>
      trap<CrossValidationSpec, CrossValidationResult>("crossValidation", { name: "other", op: "add-example", id: "x9", value: "high" })));
    lines.push(`clean ${describe(crossValidation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e1", value: 2 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e2", value: 4 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e3", value: 6 })));
    lines.push(describe(crossValidation({ name: "main", op: "add-example", id: "e4", value: 8 })));
    const g = gate({ question: "finish cross-validation?" });
    const status = crossValidation({ name: "main", op: "evaluate", folds: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
