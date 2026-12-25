// deming-regression trap test workflow (PM 2026-12-25i slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  demingRegression,
  type DemingRegressionResult,
  type DemingRegressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DemingRegressionInput { mode: string; label: string }
export interface DemingRegressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DemingRegressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DemingRegressionInput,
): DemingRegressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(demingRegression({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0.5 })));
    lines.push(describe(demingRegression({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(demingRegression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(demingRegression({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0.5 })));
    lines.push(attempt("bad-op", () => demingRegression({ name: "main", op: "peek" } as unknown as DemingRegressionSpec)));
    lines.push(attempt("reconfigure", () => demingRegression({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0.5 })));
    lines.push(attempt("query-before-configure", () => demingRegression({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-x", () => demingRegression({ name: "other", op: "configure", x: [1], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0.5 } as unknown as DemingRegressionSpec)));
    lines.push(attempt("bad-y", () => demingRegression({ name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1], lambda: 0.5 } as unknown as DemingRegressionSpec)));
    lines.push(attempt("bad-lambda", () => demingRegression({ name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0 } as unknown as DemingRegressionSpec)));
    lines.push(attempt("bad-probe", () => demingRegression({ name: "main", op: "query", probe: 0 } as unknown as DemingRegressionSpec)));
    lines.push(attempt("x-on-query", () => demingRegression({ name: "main", op: "query", x: [1, 2, 3, 4, 5], probe: 1 } as unknown as DemingRegressionSpec)));
    lines.push(attempt("secret-name", () => demingRegression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => demingRegression({ name: "main", op: "status", password: "x" } as unknown as DemingRegressionSpec)));
    lines.push(attempt("unknown-field", () => demingRegression({ name: "main", op: "status", retries: 3 } as unknown as DemingRegressionSpec)));
    lines.push(`clean ${describe(demingRegression({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(demingRegression({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DemingRegressionSpec, DemingRegressionResult>("demingRegression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DemingRegressionSpec, DemingRegressionResult>("demingRegression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-lambda", () =>
      trap<DemingRegressionSpec, DemingRegressionResult>("demingRegression", { name: "other", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0 })));
    lines.push(`clean ${describe(demingRegression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(demingRegression({ name: "main", op: "configure", x: [1, 2, 3, 4, 5], y: [1.1, 1.9, 3.2, 3.8, 5.1], lambda: 0.5 })));
    const g = gate({ question: "finish deming-regression?" });
    const status = demingRegression({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
