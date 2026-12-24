// perceptron trap test workflow (PM
// 2026-12-23u slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  perceptron,
  type PerceptronResult,
  type PerceptronSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PerceptronInput { mode: string; label: string }
export interface PerceptronOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PerceptronResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:models=${r.models.join(";") || "-"}`;
}

export default function run(
  input: PerceptronInput,
): PerceptronOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "p2", label: 1, x: 1, y: 2 })));
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "n1", label: -1, x: -1, y: -2 })));
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "n2", label: -1, x: -2, y: -1 })));
    lines.push(describe(perceptron({ name: "sep", op: "train", epochs: 100 })));
    lines.push(describe(perceptron({ name: "sep", op: "classify", x: 3, y: 0 })));
    lines.push(describe(perceptron({ name: "sep", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "n1", label: -1, x: -1, y: -2 })));
    lines.push(describe(perceptron({ name: "solo", op: "add-example", id: "p1", label: 1, x: 1, y: 1 })));
    lines.push(describe(perceptron({ name: "xor", op: "add-example", id: "a", label: 1, x: 1, y: 1 })));
    lines.push(describe(perceptron({ name: "xor", op: "add-example", id: "b", label: 1, x: -1, y: -1 })));
    lines.push(describe(perceptron({ name: "xor", op: "add-example", id: "c", label: -1, x: 1, y: -1 })));
    lines.push(describe(perceptron({ name: "xor", op: "add-example", id: "d", label: -1, x: -1, y: 1 })));
    lines.push(attempt("bad-op", () => perceptron({ name: "sep", op: "peek" } as unknown as PerceptronSpec)));
    lines.push(attempt("duplicate-id", () => perceptron({ name: "sep", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(attempt("bad-label", () => perceptron({ name: "sep", op: "add-example", id: "q1", label: 2, x: 0, y: 0 })));
    lines.push(attempt("classify-before-train", () => perceptron({ name: "fresh", op: "classify", x: 1, y: 1 })));
    lines.push(attempt("train-one-label", () => perceptron({ name: "solo", op: "train", epochs: 10 })));
    lines.push(attempt("non-separable", () => perceptron({ name: "xor", op: "train", epochs: 50 })));
    lines.push(attempt("epochs-on-add", () => perceptron({ name: "sep", op: "add-example", id: "q2", label: 1, x: 0, y: 0, epochs: 3 })));
    lines.push(attempt("secret-name", () => perceptron({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => perceptron({ name: "sep", op: "status", password: "x" } as unknown as PerceptronSpec)));
    lines.push(attempt("unknown-field", () => perceptron({ name: "sep", op: "status", retries: 3 } as unknown as PerceptronSpec)));
    lines.push(`clean ${describe(perceptron({ name: "sep", op: "train", epochs: 10 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PerceptronSpec, PerceptronResult>("perceptron", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PerceptronSpec, PerceptronResult>("perceptron", { name: "sep", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-label", () =>
      trap<PerceptronSpec, PerceptronResult>("perceptron", { name: "sep", op: "add-example", id: "q1", label: 7, x: 0, y: 0 })));
    lines.push(`clean ${describe(perceptron({ name: "sep", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(describe(perceptron({ name: "sep", op: "add-example", id: "n1", label: -1, x: -1, y: -2 })));
    const g = gate({ question: "finish perceptron?" });
    const status = perceptron({ name: "sep", op: "train", epochs: 100 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
