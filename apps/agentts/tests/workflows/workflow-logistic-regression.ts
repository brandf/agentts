// logistic-regression trap test workflow (PM
// 2026-12-23u slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  logisticRegression,
  type LogisticRegressionResult,
  type LogisticRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LogisticRegressionInput { mode: string; label: string }
export interface LogisticRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LogisticRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:models=${r.models.join(";") || "-"}`;
}

export default function run(
  input: LogisticRegressionInput,
): LogisticRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "p2", label: 1, x: 1, y: 2 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "n1", label: 0, x: -1, y: -2 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "n2", label: 0, x: -2, y: -1 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "train", lr: 0.5, epochs: 200 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "predict", x: 2, y: 1 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "n1", label: 0, x: -1, y: -2 })));
    lines.push(attempt("bad-op", () => logisticRegression({ name: "risk", op: "peek" } as unknown as LogisticRegressionSpec)));
    lines.push(attempt("duplicate-id", () => logisticRegression({ name: "risk", op: "add-example", id: "p1", label: 1, x: 0, y: 0 })));
    lines.push(attempt("bad-label", () => logisticRegression({ name: "risk", op: "add-example", id: "q1", label: 2, x: 0, y: 0 })));
    lines.push(attempt("predict-before-train", () => logisticRegression({ name: "fresh", op: "predict", x: 1, y: 1 })));
    lines.push(attempt("bad-lr", () => logisticRegression({ name: "risk", op: "train", lr: 0, epochs: 10 })));
    lines.push(attempt("bad-epochs", () => logisticRegression({ name: "risk", op: "train", lr: 0.5, epochs: 0 })));
    lines.push(attempt("lr-on-add", () => logisticRegression({ name: "risk", op: "add-example", id: "q2", label: 1, x: 0, y: 0, lr: 0.5 })));
    lines.push(attempt("secret-name", () => logisticRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => logisticRegression({ name: "risk", op: "status", password: "x" } as unknown as LogisticRegressionSpec)));
    lines.push(attempt("unknown-field", () => logisticRegression({ name: "risk", op: "status", retries: 3 } as unknown as LogisticRegressionSpec)));
    lines.push(`clean ${describe(logisticRegression({ name: "risk", op: "train", lr: 0.5, epochs: 10 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LogisticRegressionSpec, LogisticRegressionResult>("logisticRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LogisticRegressionSpec, LogisticRegressionResult>("logisticRegression", { name: "risk", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lr", () =>
      trap<LogisticRegressionSpec, LogisticRegressionResult>("logisticRegression", { name: "risk", op: "train", lr: "fast", epochs: 10 })));
    lines.push(`clean ${describe(logisticRegression({ name: "risk", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "p1", label: 1, x: 2, y: 1 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "p2", label: 1, x: 1, y: 2 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "n1", label: 0, x: -1, y: -2 })));
    lines.push(describe(logisticRegression({ name: "risk", op: "add-example", id: "n2", label: 0, x: -2, y: -1 })));
    const g = gate({ question: "finish logistic-regression?" });
    const status = logisticRegression({ name: "risk", op: "train", lr: 0.5, epochs: 200 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
