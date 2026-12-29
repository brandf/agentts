// monte-carlo-var trap test workflow (sequence 2026-12-29i slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  monteCarloVar,
  type MonteCarloVarResult,
  type MonteCarloVarSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MonteCarloVarInput { mode: string; label: string }
export interface MonteCarloVarOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MonteCarloVarResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MonteCarloVarInput,
): MonteCarloVarOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(monteCarloVar({ name: "main", op: "configure", mcvarfigures: [0.84, 7] })));
    lines.push(describe(monteCarloVar({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(monteCarloVar({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(monteCarloVar({ name: "main", op: "configure", mcvarfigures: [0.84, 7] })));
    lines.push(attempt("bad-op", () => monteCarloVar({ name: "main", op: "peek" } as unknown as MonteCarloVarSpec)));
    lines.push(attempt("reconfigure", () => monteCarloVar({ name: "main", op: "configure", mcvarfigures: [0.84, 7] })));
    lines.push(attempt("query-before-configure", () => monteCarloVar({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-mcvarfigures", () => monteCarloVar({ name: "other", op: "configure", mcvarfigures: [] } as unknown as MonteCarloVarSpec)));
    lines.push(attempt("bad-probe", () => monteCarloVar({ name: "main", op: "query", probe: 0 } as unknown as MonteCarloVarSpec)));
    lines.push(attempt("mcvarfigures-on-query", () => monteCarloVar({ name: "main", op: "query", mcvarfigures: [0.84, 7], probe: 1 } as unknown as MonteCarloVarSpec)));
    lines.push(attempt("secret-name", () => monteCarloVar({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => monteCarloVar({ name: "main", op: "status", password: "x" } as unknown as MonteCarloVarSpec)));
    lines.push(attempt("unknown-field", () => monteCarloVar({ name: "main", op: "status", retries: 3 } as unknown as MonteCarloVarSpec)));
    lines.push(`clean ${describe(monteCarloVar({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(monteCarloVar({ name: "main", op: "configure", mcvarfigures: [0.84, 7] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MonteCarloVarSpec, MonteCarloVarResult>("monteCarloVar", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MonteCarloVarSpec, MonteCarloVarResult>("monteCarloVar", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-mcvarfigures", () =>
      trap<MonteCarloVarSpec, MonteCarloVarResult>("monteCarloVar", { name: "other", op: "configure", mcvarfigures: [] })));
    lines.push(`clean ${describe(monteCarloVar({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(monteCarloVar({ name: "main", op: "configure", mcvarfigures: [0.84, 7] })));
    const g = gate({ question: "finish monte-carlo-var?" });
    const status = monteCarloVar({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
