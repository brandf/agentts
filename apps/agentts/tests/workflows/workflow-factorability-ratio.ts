// factorability-ratio trap test workflow (sequence 2026-12-25cg slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  factorabilityRatio,
  type FactorabilityRatioResult,
  type FactorabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FactorabilityRatioInput { mode: string; label: string }
export interface FactorabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FactorabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FactorabilityRatioInput,
): FactorabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(factorabilityRatio({ name: "main", op: "configure", factorabilityfigures: [680, 1000, 350] })));
    lines.push(describe(factorabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(factorabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(factorabilityRatio({ name: "main", op: "configure", factorabilityfigures: [680, 1000, 350] })));
    lines.push(attempt("bad-op", () => factorabilityRatio({ name: "main", op: "peek" } as unknown as FactorabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => factorabilityRatio({ name: "main", op: "configure", factorabilityfigures: [680, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => factorabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-factorabilityfigures", () => factorabilityRatio({ name: "other", op: "configure", factorabilityfigures: [] } as unknown as FactorabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => factorabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FactorabilityRatioSpec)));
    lines.push(attempt("factorabilityfigures-on-query", () => factorabilityRatio({ name: "main", op: "query", factorabilityfigures: [680, 1000, 350], probe: 1 } as unknown as FactorabilityRatioSpec)));
    lines.push(attempt("secret-name", () => factorabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => factorabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FactorabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => factorabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FactorabilityRatioSpec)));
    lines.push(`clean ${describe(factorabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(factorabilityRatio({ name: "main", op: "configure", factorabilityfigures: [680, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FactorabilityRatioSpec, FactorabilityRatioResult>("factorabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FactorabilityRatioSpec, FactorabilityRatioResult>("factorabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-factorabilityfigures", () =>
      trap<FactorabilityRatioSpec, FactorabilityRatioResult>("factorabilityRatio", { name: "other", op: "configure", factorabilityfigures: [] })));
    lines.push(`clean ${describe(factorabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(factorabilityRatio({ name: "main", op: "configure", factorabilityfigures: [680, 1000, 350] })));
    const g = gate({ question: "finish factorability-ratio?" });
    const status = factorabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
