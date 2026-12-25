// isotonic-regression trap test workflow (PM
// 2026-12-24m slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  isotonicRegression,
  type IsotonicRegressionResult,
  type IsotonicRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IsotonicRegressionInput { mode: string; label: string }
export interface IsotonicRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IsotonicRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IsotonicRegressionInput,
): IsotonicRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(isotonicRegression({ name: "main", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1, 1, 1, 1] })));
    lines.push(describe(isotonicRegression({ name: "main", op: "query", probe: 2 })));
    lines.push(describe(isotonicRegression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(isotonicRegression({ name: "main", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1, 1, 1, 1] })));
    lines.push(attempt("bad-op", () => isotonicRegression({ name: "main", op: "peek" } as unknown as IsotonicRegressionSpec)));
    lines.push(attempt("reconfigure", () => isotonicRegression({ name: "main", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1, 1, 1, 1] })));
    lines.push(attempt("query-before-configure", () => isotonicRegression({ name: "fresh", op: "query", probe: 2 })));
    lines.push(attempt("bad-values", () => isotonicRegression({ name: "other", op: "configure", values: [], weights: [] } as unknown as IsotonicRegressionSpec)));
    lines.push(attempt("bad-weights", () => isotonicRegression({ name: "other", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 0, 1, 1, 1] } as unknown as IsotonicRegressionSpec)));
    lines.push(attempt("bad-probe", () => isotonicRegression({ name: "main", op: "query", probe: 0 } as unknown as IsotonicRegressionSpec)));
    lines.push(attempt("values-on-query", () => isotonicRegression({ name: "main", op: "query", values: [1, 3, 2, 5, 4], probe: 2 } as unknown as IsotonicRegressionSpec)));
    lines.push(attempt("secret-name", () => isotonicRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => isotonicRegression({ name: "main", op: "status", password: "x" } as unknown as IsotonicRegressionSpec)));
    lines.push(attempt("unknown-field", () => isotonicRegression({ name: "main", op: "status", retries: 3 } as unknown as IsotonicRegressionSpec)));
    lines.push(`clean ${describe(isotonicRegression({ name: "main", op: "query", probe: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(isotonicRegression({ name: "main", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1, 1, 1, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IsotonicRegressionSpec, IsotonicRegressionResult>("isotonicRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IsotonicRegressionSpec, IsotonicRegressionResult>("isotonicRegression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-weights", () =>
      trap<IsotonicRegressionSpec, IsotonicRegressionResult>("isotonicRegression", { name: "other", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1] })));
    lines.push(`clean ${describe(isotonicRegression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(isotonicRegression({ name: "main", op: "configure", values: [1, 3, 2, 5, 4], weights: [1, 1, 1, 1, 1] })));
    const g = gate({ question: "finish isotonic-regression?" });
    const status = isotonicRegression({ name: "main", op: "query", probe: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
