// linear-regression trap test workflow (PM
// 2026-12-23s slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  linearRegression,
  type LinearRegressionResult,
  type LinearRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LinearRegressionInput { mode: string; label: string }
export interface LinearRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LinearRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:points=${r.points.join(";") || "-"}:fits=${r.fits.join(";") || "-"}`;
}

export default function run(
  input: LinearRegressionInput,
): LinearRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 0, y: 1 })));
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 1, y: 3 })));
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 2, y: 5 })));
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 3, y: 7 })));
    lines.push(describe(linearRegression({ name: "trend", op: "fit" })));
    lines.push(describe(linearRegression({ name: "trend", op: "predict", x: 10 })));
    lines.push(describe(linearRegression({ name: "trend", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 0, y: 1 })));
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 1, y: 3 })));
    lines.push(describe(linearRegression({ name: "flat", op: "add-point", x: 1, y: 1 })));
    lines.push(describe(linearRegression({ name: "flat", op: "add-point", x: 1, y: 2 })));
    lines.push(attempt("bad-op", () => linearRegression({ name: "trend", op: "peek" } as unknown as LinearRegressionSpec)));
    lines.push(attempt("duplicate-point", () => linearRegression({ name: "trend", op: "add-point", x: 0, y: 1 })));
    lines.push(attempt("degenerate-x", () => linearRegression({ name: "flat", op: "fit" })));
    lines.push(attempt("predict-before-fit", () => linearRegression({ name: "trend", op: "predict", x: 4 })));
    lines.push(attempt("y-on-predict", () => linearRegression({ name: "trend", op: "predict", x: 4, y: 9 })));
    lines.push(attempt("bad-x", () => linearRegression({ name: "trend", op: "add-point", x: "soon", y: 9 } as unknown as LinearRegressionSpec)));
    lines.push(attempt("secret-name", () => linearRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => linearRegression({ name: "trend", op: "status", password: "x" } as unknown as LinearRegressionSpec)));
    lines.push(attempt("unknown-field", () => linearRegression({ name: "trend", op: "status", retries: 3 } as unknown as LinearRegressionSpec)));
    lines.push(describe(linearRegression({ name: "trend", op: "fit" })));
    lines.push(`clean ${describe(linearRegression({ name: "trend", op: "predict", x: 4 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 0, y: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LinearRegressionSpec, LinearRegressionResult>("linearRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LinearRegressionSpec, LinearRegressionResult>("linearRegression", { name: "trend", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-x-garbage", () =>
      trap<LinearRegressionSpec, LinearRegressionResult>("linearRegression", { name: "trend", op: "add-point", x: "soon", y: 3 })));
    lines.push(`clean ${describe(linearRegression({ name: "trend", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 0, y: 1 })));
    lines.push(describe(linearRegression({ name: "trend", op: "add-point", x: 2, y: 5 })));
    const g = gate({ question: "finish linear-regression?" });
    const status = linearRegression({ name: "trend", op: "fit" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
