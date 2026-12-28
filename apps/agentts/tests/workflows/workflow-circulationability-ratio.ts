// circulationability-ratio trap test workflow (sequence 2026-12-25cw slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  circulationabilityRatio,
  type CirculationabilityRatioResult,
  type CirculationabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CirculationabilityRatioInput { mode: string; label: string }
export interface CirculationabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CirculationabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CirculationabilityRatioInput,
): CirculationabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(circulationabilityRatio({ name: "main", op: "configure", circulationabilityfigures: [890, 1000, 660] })));
    lines.push(describe(circulationabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(circulationabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(circulationabilityRatio({ name: "main", op: "configure", circulationabilityfigures: [890, 1000, 660] })));
    lines.push(attempt("bad-op", () => circulationabilityRatio({ name: "main", op: "peek" } as unknown as CirculationabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => circulationabilityRatio({ name: "main", op: "configure", circulationabilityfigures: [890, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => circulationabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-circulationabilityfigures", () => circulationabilityRatio({ name: "other", op: "configure", circulationabilityfigures: [] } as unknown as CirculationabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => circulationabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CirculationabilityRatioSpec)));
    lines.push(attempt("circulationabilityfigures-on-query", () => circulationabilityRatio({ name: "main", op: "query", circulationabilityfigures: [890, 1000, 660], probe: 1 } as unknown as CirculationabilityRatioSpec)));
    lines.push(attempt("secret-name", () => circulationabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => circulationabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CirculationabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => circulationabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CirculationabilityRatioSpec)));
    lines.push(`clean ${describe(circulationabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(circulationabilityRatio({ name: "main", op: "configure", circulationabilityfigures: [890, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CirculationabilityRatioSpec, CirculationabilityRatioResult>("circulationabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CirculationabilityRatioSpec, CirculationabilityRatioResult>("circulationabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-circulationabilityfigures", () =>
      trap<CirculationabilityRatioSpec, CirculationabilityRatioResult>("circulationabilityRatio", { name: "other", op: "configure", circulationabilityfigures: [] })));
    lines.push(`clean ${describe(circulationabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(circulationabilityRatio({ name: "main", op: "configure", circulationabilityfigures: [890, 1000, 660] })));
    const g = gate({ question: "finish circulationability-ratio?" });
    const status = circulationabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
