// ridge-regression trap test workflow (PM
// 2026-12-23w slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ridgeRegression,
  type RidgeRegressionResult,
  type RidgeRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RidgeRegressionInput { mode: string; label: string }
export interface RidgeRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RidgeRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:models=${r.models.join(";") || "-"}`;
}

export default function run(
  input: RidgeRegressionInput,
): RidgeRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e1", x: 0, y: 1 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e2", x: 1, y: 3 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e3", x: 2, y: 5 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "train", lambda: 1 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "predict", x: 3 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e1", x: 0, y: 1 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e2", x: 1, y: 3 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e3", x: 2, y: 5 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "train", lambda: 1 })));
    lines.push(attempt("bad-op", () => ridgeRegression({ name: "main", op: "peek" } as unknown as RidgeRegressionSpec)));
    lines.push(attempt("duplicate-id", () => ridgeRegression({ name: "main", op: "add-example", id: "e1", x: 0, y: 1 })));
    lines.push(attempt("predict-before-train", () => ridgeRegression({ name: "fresh", op: "predict", x: 1 })));
    lines.push(attempt("bad-lambda", () => ridgeRegression({ name: "other", op: "train", lambda: -1 })));
    lines.push(attempt("add-after-train", () => ridgeRegression({ name: "main", op: "add-example", id: "e4", x: 3, y: 7 })));
    lines.push(attempt("lambda-on-add-example", () => ridgeRegression({ name: "other", op: "add-example", id: "e9", x: 0, y: 0, lambda: 1 })));
    lines.push(attempt("secret-name", () => ridgeRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ridgeRegression({ name: "main", op: "status", password: "x" } as unknown as RidgeRegressionSpec)));
    lines.push(attempt("unknown-field", () => ridgeRegression({ name: "main", op: "status", retries: 3 } as unknown as RidgeRegressionSpec)));

    lines.push(`clean ${describe(ridgeRegression({ name: "main", op: "predict", x: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e1", x: 0, y: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RidgeRegressionSpec, RidgeRegressionResult>("ridgeRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RidgeRegressionSpec, RidgeRegressionResult>("ridgeRegression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-x", () =>
      trap<RidgeRegressionSpec, RidgeRegressionResult>("ridgeRegression", { name: "other", op: "add-example", id: "e9", x: "many", y: 1 })));
    lines.push(`clean ${describe(ridgeRegression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e1", x: 0, y: 1 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e2", x: 1, y: 3 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "add-example", id: "e3", x: 2, y: 5 })));
    lines.push(describe(ridgeRegression({ name: "main", op: "train", lambda: 1 })));
    const g = gate({ question: "finish ridge-regression?" });
    const status = ridgeRegression({ name: "main", op: "predict", x: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
