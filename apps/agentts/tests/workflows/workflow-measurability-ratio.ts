// measurability-ratio trap test workflow (sequence 2026-12-25cp slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  measurabilityRatio,
  type MeasurabilityRatioResult,
  type MeasurabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MeasurabilityRatioInput { mode: string; label: string }
export interface MeasurabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MeasurabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MeasurabilityRatioInput,
): MeasurabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(measurabilityRatio({ name: "main", op: "configure", measurabilityfigures: [730, 1000, 440] })));
    lines.push(describe(measurabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(measurabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(measurabilityRatio({ name: "main", op: "configure", measurabilityfigures: [730, 1000, 440] })));
    lines.push(attempt("bad-op", () => measurabilityRatio({ name: "main", op: "peek" } as unknown as MeasurabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => measurabilityRatio({ name: "main", op: "configure", measurabilityfigures: [730, 1000, 440] })));
    lines.push(attempt("query-before-configure", () => measurabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-measurabilityfigures", () => measurabilityRatio({ name: "other", op: "configure", measurabilityfigures: [] } as unknown as MeasurabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => measurabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MeasurabilityRatioSpec)));
    lines.push(attempt("measurabilityfigures-on-query", () => measurabilityRatio({ name: "main", op: "query", measurabilityfigures: [730, 1000, 440], probe: 1 } as unknown as MeasurabilityRatioSpec)));
    lines.push(attempt("secret-name", () => measurabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => measurabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MeasurabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => measurabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MeasurabilityRatioSpec)));
    lines.push(`clean ${describe(measurabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(measurabilityRatio({ name: "main", op: "configure", measurabilityfigures: [730, 1000, 440] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MeasurabilityRatioSpec, MeasurabilityRatioResult>("measurabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MeasurabilityRatioSpec, MeasurabilityRatioResult>("measurabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-measurabilityfigures", () =>
      trap<MeasurabilityRatioSpec, MeasurabilityRatioResult>("measurabilityRatio", { name: "other", op: "configure", measurabilityfigures: [] })));
    lines.push(`clean ${describe(measurabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(measurabilityRatio({ name: "main", op: "configure", measurabilityfigures: [730, 1000, 440] })));
    const g = gate({ question: "finish measurability-ratio?" });
    const status = measurabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
