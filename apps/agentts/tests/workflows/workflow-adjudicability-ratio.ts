// adjudicability-ratio trap test workflow (sequence 2026-12-25cc slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  adjudicabilityRatio,
  type AdjudicabilityRatioResult,
  type AdjudicabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AdjudicabilityRatioInput { mode: string; label: string }
export interface AdjudicabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AdjudicabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AdjudicabilityRatioInput,
): AdjudicabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(adjudicabilityRatio({ name: "main", op: "configure", adjudicabilityfigures: [810, 1000, 520] })));
    lines.push(describe(adjudicabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(adjudicabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(adjudicabilityRatio({ name: "main", op: "configure", adjudicabilityfigures: [810, 1000, 520] })));
    lines.push(attempt("bad-op", () => adjudicabilityRatio({ name: "main", op: "peek" } as unknown as AdjudicabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => adjudicabilityRatio({ name: "main", op: "configure", adjudicabilityfigures: [810, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => adjudicabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adjudicabilityfigures", () => adjudicabilityRatio({ name: "other", op: "configure", adjudicabilityfigures: [] } as unknown as AdjudicabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => adjudicabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AdjudicabilityRatioSpec)));
    lines.push(attempt("adjudicabilityfigures-on-query", () => adjudicabilityRatio({ name: "main", op: "query", adjudicabilityfigures: [810, 1000, 520], probe: 1 } as unknown as AdjudicabilityRatioSpec)));
    lines.push(attempt("secret-name", () => adjudicabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => adjudicabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AdjudicabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => adjudicabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AdjudicabilityRatioSpec)));
    lines.push(`clean ${describe(adjudicabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(adjudicabilityRatio({ name: "main", op: "configure", adjudicabilityfigures: [810, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AdjudicabilityRatioSpec, AdjudicabilityRatioResult>("adjudicabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AdjudicabilityRatioSpec, AdjudicabilityRatioResult>("adjudicabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-adjudicabilityfigures", () =>
      trap<AdjudicabilityRatioSpec, AdjudicabilityRatioResult>("adjudicabilityRatio", { name: "other", op: "configure", adjudicabilityfigures: [] })));
    lines.push(`clean ${describe(adjudicabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(adjudicabilityRatio({ name: "main", op: "configure", adjudicabilityfigures: [810, 1000, 520] })));
    const g = gate({ question: "finish adjudicability-ratio?" });
    const status = adjudicabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
