// population-attributable-fraction trap test workflow (PM 2026-12-25e slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  populationAttributableFraction,
  type PopulationAttributableFractionResult,
  type PopulationAttributableFractionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PopulationAttributableFractionInput { mode: string; label: string }
export interface PopulationAttributableFractionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PopulationAttributableFractionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PopulationAttributableFractionInput,
): PopulationAttributableFractionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(populationAttributableFraction({ name: "main", op: "configure", prevalence: 0.25, relativerisk: 2 })));
    lines.push(describe(populationAttributableFraction({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(populationAttributableFraction({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(populationAttributableFraction({ name: "main", op: "configure", prevalence: 0.25, relativerisk: 2 })));
    lines.push(attempt("bad-op", () => populationAttributableFraction({ name: "main", op: "peek" } as unknown as PopulationAttributableFractionSpec)));
    lines.push(attempt("reconfigure", () => populationAttributableFraction({ name: "main", op: "configure", prevalence: 0.25, relativerisk: 2 })));
    lines.push(attempt("query-before-configure", () => populationAttributableFraction({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-prevalence", () => populationAttributableFraction({ name: "other", op: "configure", prevalence: 2, relativerisk: 2 } as unknown as PopulationAttributableFractionSpec)));
    lines.push(attempt("bad-relativerisk", () => populationAttributableFraction({ name: "other", op: "configure", prevalence: 0.25, relativerisk: 0 } as unknown as PopulationAttributableFractionSpec)));
    lines.push(attempt("bad-probe", () => populationAttributableFraction({ name: "main", op: "query", probe: 0 } as unknown as PopulationAttributableFractionSpec)));
    lines.push(attempt("prevalence-on-query", () => populationAttributableFraction({ name: "main", op: "query", prevalence: 0.25, probe: 1 } as unknown as PopulationAttributableFractionSpec)));
    lines.push(attempt("secret-name", () => populationAttributableFraction({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => populationAttributableFraction({ name: "main", op: "status", password: "x" } as unknown as PopulationAttributableFractionSpec)));
    lines.push(attempt("unknown-field", () => populationAttributableFraction({ name: "main", op: "status", retries: 3 } as unknown as PopulationAttributableFractionSpec)));
    lines.push(`clean ${describe(populationAttributableFraction({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(populationAttributableFraction({ name: "main", op: "configure", prevalence: 0.25, relativerisk: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PopulationAttributableFractionSpec, PopulationAttributableFractionResult>("populationAttributableFraction", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PopulationAttributableFractionSpec, PopulationAttributableFractionResult>("populationAttributableFraction", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-relativerisk", () =>
      trap<PopulationAttributableFractionSpec, PopulationAttributableFractionResult>("populationAttributableFraction", { name: "other", op: "configure", prevalence: 0.25, relativerisk: 0 })));
    lines.push(`clean ${describe(populationAttributableFraction({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(populationAttributableFraction({ name: "main", op: "configure", prevalence: 0.25, relativerisk: 2 })));
    const g = gate({ question: "finish population-attributable-fraction?" });
    const status = populationAttributableFraction({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
