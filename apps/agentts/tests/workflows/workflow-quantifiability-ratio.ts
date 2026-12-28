// quantifiability-ratio trap test workflow (sequence 2026-12-25cp slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quantifiabilityRatio,
  type QuantifiabilityRatioResult,
  type QuantifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuantifiabilityRatioInput { mode: string; label: string }
export interface QuantifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuantifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuantifiabilityRatioInput,
): QuantifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quantifiabilityRatio({ name: "main", op: "configure", quantifiabilityfigures: [620, 1000, 330] })));
    lines.push(describe(quantifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(quantifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quantifiabilityRatio({ name: "main", op: "configure", quantifiabilityfigures: [620, 1000, 330] })));
    lines.push(attempt("bad-op", () => quantifiabilityRatio({ name: "main", op: "peek" } as unknown as QuantifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => quantifiabilityRatio({ name: "main", op: "configure", quantifiabilityfigures: [620, 1000, 330] })));
    lines.push(attempt("query-before-configure", () => quantifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-quantifiabilityfigures", () => quantifiabilityRatio({ name: "other", op: "configure", quantifiabilityfigures: [] } as unknown as QuantifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => quantifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as QuantifiabilityRatioSpec)));
    lines.push(attempt("quantifiabilityfigures-on-query", () => quantifiabilityRatio({ name: "main", op: "query", quantifiabilityfigures: [620, 1000, 330], probe: 1 } as unknown as QuantifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => quantifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quantifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as QuantifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => quantifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as QuantifiabilityRatioSpec)));
    lines.push(`clean ${describe(quantifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quantifiabilityRatio({ name: "main", op: "configure", quantifiabilityfigures: [620, 1000, 330] })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuantifiabilityRatioSpec, QuantifiabilityRatioResult>("quantifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuantifiabilityRatioSpec, QuantifiabilityRatioResult>("quantifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-quantifiabilityfigures", () =>
      trap<QuantifiabilityRatioSpec, QuantifiabilityRatioResult>("quantifiabilityRatio", { name: "other", op: "configure", quantifiabilityfigures: [] })));
    lines.push(`clean ${describe(quantifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quantifiabilityRatio({ name: "main", op: "configure", quantifiabilityfigures: [620, 1000, 330] })));
    const g = gate({ question: "finish quantifiability-ratio?" });
    const status = quantifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
