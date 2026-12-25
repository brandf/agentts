// chi-squared-test trap test workflow (PM
// 2026-12-24o slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chiSquaredTest,
  type ChiSquaredTestResult,
  type ChiSquaredTestSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChiSquaredTestInput { mode: string; label: string }
export interface ChiSquaredTestOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChiSquaredTestResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChiSquaredTestInput,
): ChiSquaredTestOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chiSquaredTest({ name: "main", op: "configure", observed: [18, 22, 15, 25, 20], expected: [20, 20, 20, 20, 20] })));
    lines.push(describe(chiSquaredTest({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(chiSquaredTest({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chiSquaredTest({ name: "main", op: "configure", observed: [18, 22, 15, 25, 20], expected: [20, 20, 20, 20, 20] })));
    lines.push(attempt("bad-op", () => chiSquaredTest({ name: "main", op: "peek" } as unknown as ChiSquaredTestSpec)));
    lines.push(attempt("reconfigure", () => chiSquaredTest({ name: "main", op: "configure", observed: [18, 22, 15, 25, 20], expected: [20, 20, 20, 20, 20] })));
    lines.push(attempt("query-before-configure", () => chiSquaredTest({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-observed", () => chiSquaredTest({ name: "other", op: "configure", observed: [10, -1, 5], expected: [5, 5, 5] } as unknown as ChiSquaredTestSpec)));
    lines.push(attempt("bad-expected", () => chiSquaredTest({ name: "other", op: "configure", observed: [10, 10], expected: [10, 0] } as unknown as ChiSquaredTestSpec)));
    lines.push(attempt("bad-probe", () => chiSquaredTest({ name: "main", op: "query", probe: 0 } as unknown as ChiSquaredTestSpec)));
    lines.push(attempt("observed-on-query", () => chiSquaredTest({ name: "main", op: "query", observed: [10, 10], probe: 1 } as unknown as ChiSquaredTestSpec)));
    lines.push(attempt("secret-name", () => chiSquaredTest({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chiSquaredTest({ name: "main", op: "status", password: "x" } as unknown as ChiSquaredTestSpec)));
    lines.push(attempt("unknown-field", () => chiSquaredTest({ name: "main", op: "status", retries: 3 } as unknown as ChiSquaredTestSpec)));
    lines.push(`clean ${describe(chiSquaredTest({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chiSquaredTest({ name: "main", op: "configure", observed: [18, 22, 15, 25, 20], expected: [20, 20, 20, 20, 20] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChiSquaredTestSpec, ChiSquaredTestResult>("chiSquaredTest", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChiSquaredTestSpec, ChiSquaredTestResult>("chiSquaredTest", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-expected", () =>
      trap<ChiSquaredTestSpec, ChiSquaredTestResult>("chiSquaredTest", { name: "other", op: "configure", observed: [10, 10, 10], expected: [10, 10] })));
    lines.push(`clean ${describe(chiSquaredTest({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chiSquaredTest({ name: "main", op: "configure", observed: [18, 22, 15, 25, 20], expected: [20, 20, 20, 20, 20] })));
    const g = gate({ question: "finish chi-squared-test?" });
    const status = chiSquaredTest({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
