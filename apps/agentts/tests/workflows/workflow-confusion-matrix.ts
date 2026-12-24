// confusion-matrix trap test workflow (PM
// 2026-12-23x slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  confusionMatrix,
  type ConfusionMatrixResult,
  type ConfusionMatrixSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConfusionMatrixInput { mode: string; label: string }
export interface ConfusionMatrixOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConfusionMatrixResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConfusionMatrixInput,
): ConfusionMatrixOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp1", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp2", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp3", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "fp1", actual: 0, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tn1", actual: 0, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tn2", actual: 0, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "fn1", actual: 1, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "compute" })));
    lines.push(describe(confusionMatrix({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp1", actual: 1, predicted: 1 })));
    lines.push(attempt("bad-op", () => confusionMatrix({ name: "main", op: "peek" } as unknown as ConfusionMatrixSpec)));
    lines.push(attempt("duplicate-id", () => confusionMatrix({ name: "main", op: "add-example", id: "tp1", actual: 0, predicted: 0 })));
    lines.push(attempt("compute-over-empty", () => confusionMatrix({ name: "fresh", op: "compute" })));
    lines.push(attempt("bad-actual", () => confusionMatrix({ name: "main", op: "add-example", id: "x1", actual: 2, predicted: 1 })));
    lines.push(attempt("bad-predicted", () => confusionMatrix({ name: "main", op: "add-example", id: "x2", actual: 1, predicted: 2 })));
    lines.push(attempt("actual-on-compute", () => confusionMatrix({ name: "main", op: "compute", actual: 1 })));
    lines.push(attempt("secret-name", () => confusionMatrix({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => confusionMatrix({ name: "main", op: "status", password: "x" } as unknown as ConfusionMatrixSpec)));
    lines.push(attempt("unknown-field", () => confusionMatrix({ name: "main", op: "status", retries: 3 } as unknown as ConfusionMatrixSpec)));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp2", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp3", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "fp1", actual: 0, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tn1", actual: 0, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tn2", actual: 0, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "fn1", actual: 1, predicted: 0 })));
    lines.push(`clean ${describe(confusionMatrix({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp1", actual: 1, predicted: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConfusionMatrixSpec, ConfusionMatrixResult>("confusionMatrix", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConfusionMatrixSpec, ConfusionMatrixResult>("confusionMatrix", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-actual", () =>
      trap<ConfusionMatrixSpec, ConfusionMatrixResult>("confusionMatrix", { name: "other", op: "add-example", id: "x9", actual: "yes", predicted: 1 })));
    lines.push(`clean ${describe(confusionMatrix({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp1", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp2", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tp3", actual: 1, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "fp1", actual: 0, predicted: 1 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tn1", actual: 0, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "tn2", actual: 0, predicted: 0 })));
    lines.push(describe(confusionMatrix({ name: "main", op: "add-example", id: "fn1", actual: 1, predicted: 0 })));
    const g = gate({ question: "finish confusion-matrix?" });
    const status = confusionMatrix({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
