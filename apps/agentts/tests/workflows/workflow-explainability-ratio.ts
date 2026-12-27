// explainability-ratio trap test workflow (sequence 2026-12-25by slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  explainabilityRatio,
  type ExplainabilityRatioResult,
  type ExplainabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExplainabilityRatioInput { mode: string; label: string }
export interface ExplainabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExplainabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExplainabilityRatioInput,
): ExplainabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(explainabilityRatio({ name: "main", op: "configure", explainabilityfigures: [790, 1000, 510] })));
    lines.push(describe(explainabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(explainabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(explainabilityRatio({ name: "main", op: "configure", explainabilityfigures: [790, 1000, 510] })));
    lines.push(attempt("bad-op", () => explainabilityRatio({ name: "main", op: "peek" } as unknown as ExplainabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => explainabilityRatio({ name: "main", op: "configure", explainabilityfigures: [790, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => explainabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-explainabilityfigures", () => explainabilityRatio({ name: "other", op: "configure", explainabilityfigures: [] } as unknown as ExplainabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => explainabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExplainabilityRatioSpec)));
    lines.push(attempt("explainabilityfigures-on-query", () => explainabilityRatio({ name: "main", op: "query", explainabilityfigures: [790, 1000, 510], probe: 1 } as unknown as ExplainabilityRatioSpec)));
    lines.push(attempt("secret-name", () => explainabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => explainabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExplainabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => explainabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExplainabilityRatioSpec)));
    lines.push(`clean ${describe(explainabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(explainabilityRatio({ name: "main", op: "configure", explainabilityfigures: [790, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExplainabilityRatioSpec, ExplainabilityRatioResult>("explainabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExplainabilityRatioSpec, ExplainabilityRatioResult>("explainabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-explainabilityfigures", () =>
      trap<ExplainabilityRatioSpec, ExplainabilityRatioResult>("explainabilityRatio", { name: "other", op: "configure", explainabilityfigures: [] })));
    lines.push(`clean ${describe(explainabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(explainabilityRatio({ name: "main", op: "configure", explainabilityfigures: [790, 1000, 510] })));
    const g = gate({ question: "finish explainability-ratio?" });
    const status = explainabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
