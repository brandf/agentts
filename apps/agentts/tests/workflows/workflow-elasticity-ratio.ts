// elasticity-ratio trap test workflow (sequence 2026-12-25ba slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  elasticityRatio,
  type ElasticityRatioResult,
  type ElasticityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ElasticityRatioInput { mode: string; label: string }
export interface ElasticityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ElasticityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ElasticityRatioInput,
): ElasticityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(elasticityRatio({ name: "main", op: "configure", elasticityfigures: [810, 1000, 700] })));
    lines.push(describe(elasticityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(elasticityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(elasticityRatio({ name: "main", op: "configure", elasticityfigures: [810, 1000, 700] })));
    lines.push(attempt("bad-op", () => elasticityRatio({ name: "main", op: "peek" } as unknown as ElasticityRatioSpec)));
    lines.push(attempt("reconfigure", () => elasticityRatio({ name: "main", op: "configure", elasticityfigures: [810, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => elasticityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-elasticityfigures", () => elasticityRatio({ name: "other", op: "configure", elasticityfigures: [] } as unknown as ElasticityRatioSpec)));
    lines.push(attempt("bad-probe", () => elasticityRatio({ name: "main", op: "query", probe: 0 } as unknown as ElasticityRatioSpec)));
    lines.push(attempt("elasticityfigures-on-query", () => elasticityRatio({ name: "main", op: "query", elasticityfigures: [810, 1000, 700], probe: 1 } as unknown as ElasticityRatioSpec)));
    lines.push(attempt("secret-name", () => elasticityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => elasticityRatio({ name: "main", op: "status", password: "x" } as unknown as ElasticityRatioSpec)));
    lines.push(attempt("unknown-field", () => elasticityRatio({ name: "main", op: "status", retries: 3 } as unknown as ElasticityRatioSpec)));
    lines.push(`clean ${describe(elasticityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(elasticityRatio({ name: "main", op: "configure", elasticityfigures: [810, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ElasticityRatioSpec, ElasticityRatioResult>("elasticityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ElasticityRatioSpec, ElasticityRatioResult>("elasticityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-elasticityfigures", () =>
      trap<ElasticityRatioSpec, ElasticityRatioResult>("elasticityRatio", { name: "other", op: "configure", elasticityfigures: [] })));
    lines.push(`clean ${describe(elasticityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(elasticityRatio({ name: "main", op: "configure", elasticityfigures: [810, 1000, 700] })));
    const g = gate({ question: "finish elasticity-ratio?" });
    const status = elasticityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
