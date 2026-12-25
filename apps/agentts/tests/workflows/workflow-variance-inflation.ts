// variance-inflation trap test workflow (PM 2026-12-25b slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  varianceInflation,
  type VarianceInflationResult,
  type VarianceInflationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VarianceInflationInput { mode: string; label: string }
export interface VarianceInflationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VarianceInflationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VarianceInflationInput,
): VarianceInflationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(varianceInflation({ name: "main", op: "configure", rsquared: [0.5, 0.8, 0.2] })));
    lines.push(describe(varianceInflation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(varianceInflation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(varianceInflation({ name: "main", op: "configure", rsquared: [0.5, 0.8, 0.2] })));
    lines.push(attempt("bad-op", () => varianceInflation({ name: "main", op: "peek" } as unknown as VarianceInflationSpec)));
    lines.push(attempt("reconfigure", () => varianceInflation({ name: "main", op: "configure", rsquared: [0.5, 0.8, 0.2] })));
    lines.push(attempt("query-before-configure", () => varianceInflation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rsquared", () => varianceInflation({ name: "other", op: "configure", rsquared: [0.5] } as unknown as VarianceInflationSpec)));
    lines.push(attempt("bad-probe", () => varianceInflation({ name: "main", op: "query", probe: 0 } as unknown as VarianceInflationSpec)));
    lines.push(attempt("rsquared-on-query", () => varianceInflation({ name: "main", op: "query", rsquared: [0.5, 0.8, 0.2], probe: 1 } as unknown as VarianceInflationSpec)));
    lines.push(attempt("secret-name", () => varianceInflation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => varianceInflation({ name: "main", op: "status", password: "x" } as unknown as VarianceInflationSpec)));
    lines.push(attempt("unknown-field", () => varianceInflation({ name: "main", op: "status", retries: 3 } as unknown as VarianceInflationSpec)));
    lines.push(`clean ${describe(varianceInflation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(varianceInflation({ name: "main", op: "configure", rsquared: [0.5, 0.8, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VarianceInflationSpec, VarianceInflationResult>("varianceInflation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VarianceInflationSpec, VarianceInflationResult>("varianceInflation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rsquared", () =>
      trap<VarianceInflationSpec, VarianceInflationResult>("varianceInflation", { name: "other", op: "configure", rsquared: [0.5] })));
    lines.push(`clean ${describe(varianceInflation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(varianceInflation({ name: "main", op: "configure", rsquared: [0.5, 0.8, 0.2] })));
    const g = gate({ question: "finish variance-inflation?" });
    const status = varianceInflation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
