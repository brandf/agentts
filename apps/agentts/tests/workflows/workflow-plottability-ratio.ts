// plottability-ratio trap test workflow (sequence 2026-12-25cr slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  plottabilityRatio,
  type PlottabilityRatioResult,
  type PlottabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PlottabilityRatioInput { mode: string; label: string }
export interface PlottabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PlottabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PlottabilityRatioInput,
): PlottabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(plottabilityRatio({ name: "main", op: "configure", plottabilityfigures: [590, 1000, 340] })));
    lines.push(describe(plottabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(plottabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(plottabilityRatio({ name: "main", op: "configure", plottabilityfigures: [590, 1000, 340] })));
    lines.push(attempt("bad-op", () => plottabilityRatio({ name: "main", op: "peek" } as unknown as PlottabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => plottabilityRatio({ name: "main", op: "configure", plottabilityfigures: [590, 1000, 340] })));
    lines.push(attempt("query-before-configure", () => plottabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-plottabilityfigures", () => plottabilityRatio({ name: "other", op: "configure", plottabilityfigures: [] } as unknown as PlottabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => plottabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PlottabilityRatioSpec)));
    lines.push(attempt("plottabilityfigures-on-query", () => plottabilityRatio({ name: "main", op: "query", plottabilityfigures: [590, 1000, 340], probe: 1 } as unknown as PlottabilityRatioSpec)));
    lines.push(attempt("secret-name", () => plottabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => plottabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PlottabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => plottabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PlottabilityRatioSpec)));
    lines.push(`clean ${describe(plottabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(plottabilityRatio({ name: "main", op: "configure", plottabilityfigures: [590, 1000, 340] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PlottabilityRatioSpec, PlottabilityRatioResult>("plottabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PlottabilityRatioSpec, PlottabilityRatioResult>("plottabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-plottabilityfigures", () =>
      trap<PlottabilityRatioSpec, PlottabilityRatioResult>("plottabilityRatio", { name: "other", op: "configure", plottabilityfigures: [] })));
    lines.push(`clean ${describe(plottabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(plottabilityRatio({ name: "main", op: "configure", plottabilityfigures: [590, 1000, 340] })));
    const g = gate({ question: "finish plottability-ratio?" });
    const status = plottabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
