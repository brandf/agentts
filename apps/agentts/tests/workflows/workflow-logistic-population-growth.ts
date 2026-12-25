// logistic-population-growth trap test workflow (sequence 2026-12-25y slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  logisticPopulationGrowth,
  type LogisticPopulationGrowthResult,
  type LogisticPopulationGrowthSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LogisticPopulationGrowthInput { mode: string; label: string }
export interface LogisticPopulationGrowthOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LogisticPopulationGrowthResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LogisticPopulationGrowthInput,
): LogisticPopulationGrowthOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(logisticPopulationGrowth({ name: "main", op: "configure", population: [1000, 100, 0.2, 10] })));
    lines.push(describe(logisticPopulationGrowth({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(logisticPopulationGrowth({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(logisticPopulationGrowth({ name: "main", op: "configure", population: [1000, 100, 0.2, 10] })));
    lines.push(attempt("bad-op", () => logisticPopulationGrowth({ name: "main", op: "peek" } as unknown as LogisticPopulationGrowthSpec)));
    lines.push(attempt("reconfigure", () => logisticPopulationGrowth({ name: "main", op: "configure", population: [1000, 100, 0.2, 10] })));
    lines.push(attempt("query-before-configure", () => logisticPopulationGrowth({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-population", () => logisticPopulationGrowth({ name: "other", op: "configure", population: [] } as unknown as LogisticPopulationGrowthSpec)));
    lines.push(attempt("bad-probe", () => logisticPopulationGrowth({ name: "main", op: "query", probe: 0 } as unknown as LogisticPopulationGrowthSpec)));
    lines.push(attempt("population-on-query", () => logisticPopulationGrowth({ name: "main", op: "query", population: [1000, 100, 0.2, 10], probe: 1 } as unknown as LogisticPopulationGrowthSpec)));
    lines.push(attempt("secret-name", () => logisticPopulationGrowth({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => logisticPopulationGrowth({ name: "main", op: "status", password: "x" } as unknown as LogisticPopulationGrowthSpec)));
    lines.push(attempt("unknown-field", () => logisticPopulationGrowth({ name: "main", op: "status", retries: 3 } as unknown as LogisticPopulationGrowthSpec)));
    lines.push(`clean ${describe(logisticPopulationGrowth({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(logisticPopulationGrowth({ name: "main", op: "configure", population: [1000, 100, 0.2, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LogisticPopulationGrowthSpec, LogisticPopulationGrowthResult>("logisticPopulationGrowth", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LogisticPopulationGrowthSpec, LogisticPopulationGrowthResult>("logisticPopulationGrowth", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-population", () =>
      trap<LogisticPopulationGrowthSpec, LogisticPopulationGrowthResult>("logisticPopulationGrowth", { name: "other", op: "configure", population: [] })));
    lines.push(`clean ${describe(logisticPopulationGrowth({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(logisticPopulationGrowth({ name: "main", op: "configure", population: [1000, 100, 0.2, 10] })));
    const g = gate({ question: "finish logistic-population-growth?" });
    const status = logisticPopulationGrowth({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
