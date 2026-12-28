// encapsulationability-ratio trap test workflow (sequence 2026-12-25cy slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  encapsulationabilityRatio,
  type EncapsulationabilityRatioResult,
  type EncapsulationabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EncapsulationabilityRatioInput { mode: string; label: string }
export interface EncapsulationabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EncapsulationabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EncapsulationabilityRatioInput,
): EncapsulationabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(encapsulationabilityRatio({ name: "main", op: "configure", encapsulationabilityfigures: [810, 1000, 470] })));
    lines.push(describe(encapsulationabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(encapsulationabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(encapsulationabilityRatio({ name: "main", op: "configure", encapsulationabilityfigures: [810, 1000, 470] })));
    lines.push(attempt("bad-op", () => encapsulationabilityRatio({ name: "main", op: "peek" } as unknown as EncapsulationabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => encapsulationabilityRatio({ name: "main", op: "configure", encapsulationabilityfigures: [810, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => encapsulationabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-encapsulationabilityfigures", () => encapsulationabilityRatio({ name: "other", op: "configure", encapsulationabilityfigures: [] } as unknown as EncapsulationabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => encapsulationabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as EncapsulationabilityRatioSpec)));
    lines.push(attempt("encapsulationabilityfigures-on-query", () => encapsulationabilityRatio({ name: "main", op: "query", encapsulationabilityfigures: [810, 1000, 470], probe: 1 } as unknown as EncapsulationabilityRatioSpec)));
    lines.push(attempt("secret-name", () => encapsulationabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => encapsulationabilityRatio({ name: "main", op: "status", password: "x" } as unknown as EncapsulationabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => encapsulationabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as EncapsulationabilityRatioSpec)));
    lines.push(`clean ${describe(encapsulationabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(encapsulationabilityRatio({ name: "main", op: "configure", encapsulationabilityfigures: [810, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EncapsulationabilityRatioSpec, EncapsulationabilityRatioResult>("encapsulationabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EncapsulationabilityRatioSpec, EncapsulationabilityRatioResult>("encapsulationabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-encapsulationabilityfigures", () =>
      trap<EncapsulationabilityRatioSpec, EncapsulationabilityRatioResult>("encapsulationabilityRatio", { name: "other", op: "configure", encapsulationabilityfigures: [] })));
    lines.push(`clean ${describe(encapsulationabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(encapsulationabilityRatio({ name: "main", op: "configure", encapsulationabilityfigures: [810, 1000, 470] })));
    const g = gate({ question: "finish encapsulationability-ratio?" });
    const status = encapsulationabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
