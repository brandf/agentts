// solow-steady-state trap test workflow (sequence 2026-12-25z slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  solowSteadyState,
  type SolowSteadyStateResult,
  type SolowSteadyStateSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SolowSteadyStateInput { mode: string; label: string }
export interface SolowSteadyStateOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SolowSteadyStateResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SolowSteadyStateInput,
): SolowSteadyStateOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(solowSteadyState({ name: "main", op: "configure", economy: [0.32, 1, 0.08, 0.5] })));
    lines.push(describe(solowSteadyState({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(solowSteadyState({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(solowSteadyState({ name: "main", op: "configure", economy: [0.32, 1, 0.08, 0.5] })));
    lines.push(attempt("bad-op", () => solowSteadyState({ name: "main", op: "peek" } as unknown as SolowSteadyStateSpec)));
    lines.push(attempt("reconfigure", () => solowSteadyState({ name: "main", op: "configure", economy: [0.32, 1, 0.08, 0.5] })));
    lines.push(attempt("query-before-configure", () => solowSteadyState({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-economy", () => solowSteadyState({ name: "other", op: "configure", economy: [] } as unknown as SolowSteadyStateSpec)));
    lines.push(attempt("bad-probe", () => solowSteadyState({ name: "main", op: "query", probe: 0 } as unknown as SolowSteadyStateSpec)));
    lines.push(attempt("economy-on-query", () => solowSteadyState({ name: "main", op: "query", economy: [0.32, 1, 0.08, 0.5], probe: 1 } as unknown as SolowSteadyStateSpec)));
    lines.push(attempt("secret-name", () => solowSteadyState({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => solowSteadyState({ name: "main", op: "status", password: "x" } as unknown as SolowSteadyStateSpec)));
    lines.push(attempt("unknown-field", () => solowSteadyState({ name: "main", op: "status", retries: 3 } as unknown as SolowSteadyStateSpec)));
    lines.push(`clean ${describe(solowSteadyState({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(solowSteadyState({ name: "main", op: "configure", economy: [0.32, 1, 0.08, 0.5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SolowSteadyStateSpec, SolowSteadyStateResult>("solowSteadyState", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SolowSteadyStateSpec, SolowSteadyStateResult>("solowSteadyState", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-economy", () =>
      trap<SolowSteadyStateSpec, SolowSteadyStateResult>("solowSteadyState", { name: "other", op: "configure", economy: [] })));
    lines.push(`clean ${describe(solowSteadyState({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(solowSteadyState({ name: "main", op: "configure", economy: [0.32, 1, 0.08, 0.5] })));
    const g = gate({ question: "finish solow-steady-state?" });
    const status = solowSteadyState({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
