// differential-evolution trap test workflow (PM
// 2026-12-24m slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  differentialEvolution,
  type DifferentialEvolutionResult,
  type DifferentialEvolutionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DifferentialEvolutionInput { mode: string; label: string }
export interface DifferentialEvolutionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DifferentialEvolutionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DifferentialEvolutionInput,
): DifferentialEvolutionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(differentialEvolution({ name: "main", op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: 42 })));
    lines.push(describe(differentialEvolution({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(differentialEvolution({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(differentialEvolution({ name: "main", op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: 42 })));
    lines.push(attempt("bad-op", () => differentialEvolution({ name: "main", op: "peek" } as unknown as DifferentialEvolutionSpec)));
    lines.push(attempt("reconfigure", () => differentialEvolution({ name: "main", op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: 42 })));
    lines.push(attempt("query-before-configure", () => differentialEvolution({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bounds", () => differentialEvolution({ name: "other", op: "configure", bounds: [4, 0], coefficients: [1, -4, 5], seed: 42 } as unknown as DifferentialEvolutionSpec)));
    lines.push(attempt("bad-coefficients", () => differentialEvolution({ name: "other", op: "configure", bounds: [0, 4], coefficients: [-1, -4, 5], seed: 42 } as unknown as DifferentialEvolutionSpec)));
    lines.push(attempt("bad-probe", () => differentialEvolution({ name: "main", op: "query", probe: 0 } as unknown as DifferentialEvolutionSpec)));
    lines.push(attempt("bounds-on-query", () => differentialEvolution({ name: "main", op: "query", bounds: [0, 4], probe: 1 } as unknown as DifferentialEvolutionSpec)));
    lines.push(attempt("secret-name", () => differentialEvolution({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => differentialEvolution({ name: "main", op: "status", password: "x" } as unknown as DifferentialEvolutionSpec)));
    lines.push(attempt("unknown-field", () => differentialEvolution({ name: "main", op: "status", retries: 3 } as unknown as DifferentialEvolutionSpec)));
    lines.push(`clean ${describe(differentialEvolution({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(differentialEvolution({ name: "main", op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DifferentialEvolutionSpec, DifferentialEvolutionResult>("differentialEvolution", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DifferentialEvolutionSpec, DifferentialEvolutionResult>("differentialEvolution", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<DifferentialEvolutionSpec, DifferentialEvolutionResult>("differentialEvolution", { name: "other", op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: -1 })));
    lines.push(`clean ${describe(differentialEvolution({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(differentialEvolution({ name: "main", op: "configure", bounds: [0, 4], coefficients: [1, -4, 5], seed: 42 })));
    const g = gate({ question: "finish differential-evolution?" });
    const status = differentialEvolution({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
