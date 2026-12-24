// gradient-descent trap test workflow (PM
// 2026-12-23t slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gradientDescent,
  type GradientDescentResult,
  type GradientDescentSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GradientDescentInput { mode: string; label: string }
export interface GradientDescentOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GradientDescentResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:runs=${r.runs.join(";") || "-"}`;
}

export default function run(
  input: GradientDescentInput,
): GradientDescentOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gradientDescent({ name: "tune", op: "configure", a: 1, b: -4, c: 0, x0: 0, lr: 0.25, steps: 10 })));
    lines.push(describe(gradientDescent({ name: "tune", op: "minimize" })));
    lines.push(describe(gradientDescent({ name: "tune", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gradientDescent({ name: "tune", op: "configure", a: 1, b: -4, c: 0, x0: 0, lr: 0.25, steps: 10 })));
    lines.push(attempt("bad-op", () => gradientDescent({ name: "tune", op: "peek" } as unknown as GradientDescentSpec)));
    lines.push(attempt("reconfigure", () => gradientDescent({ name: "tune", op: "configure", a: 1, b: 0, c: 0, x0: 0, lr: 0.1, steps: 5 })));
    lines.push(attempt("minimize-before-configure", () => gradientDescent({ name: "fresh", op: "minimize" })));
    lines.push(attempt("unstable-lr", () => gradientDescent({ name: "fresh", op: "configure", a: 1, b: 0, c: 0, x0: 0, lr: 1, steps: 5 })));
    lines.push(attempt("non-convex", () => gradientDescent({ name: "fresh", op: "configure", a: -1, b: 0, c: 0, x0: 0, lr: 0.1, steps: 5 })));
    lines.push(attempt("bad-steps", () => gradientDescent({ name: "fresh", op: "configure", a: 1, b: 0, c: 0, x0: 0, lr: 0.1, steps: 0 })));
    lines.push(attempt("a-on-minimize", () => gradientDescent({ name: "tune", op: "minimize", a: 2 })));
    lines.push(attempt("secret-name", () => gradientDescent({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gradientDescent({ name: "tune", op: "status", password: "x" } as unknown as GradientDescentSpec)));
    lines.push(attempt("unknown-field", () => gradientDescent({ name: "tune", op: "status", retries: 3 } as unknown as GradientDescentSpec)));
    lines.push(`clean ${describe(gradientDescent({ name: "tune", op: "minimize" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gradientDescent({ name: "tune", op: "configure", a: 1, b: -4, c: 0, x0: 0, lr: 0.25, steps: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GradientDescentSpec, GradientDescentResult>("gradientDescent", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GradientDescentSpec, GradientDescentResult>("gradientDescent", { name: "tune", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-a-garbage", () =>
      trap<GradientDescentSpec, GradientDescentResult>("gradientDescent", { name: "fresh", op: "configure", a: "steep", b: 0, c: 0, x0: 0, lr: 0.1, steps: 5 })));
    lines.push(`clean ${describe(gradientDescent({ name: "tune", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gradientDescent({ name: "tune", op: "configure", a: 1, b: -4, c: 0, x0: 0, lr: 0.25, steps: 10 })));
    const g = gate({ question: "finish gradient-descent?" });
    const status = gradientDescent({ name: "tune", op: "minimize" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
