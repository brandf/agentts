// scalability-ratio trap test workflow (sequence 2026-12-25ba slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  scalabilityRatio,
  type ScalabilityRatioResult,
  type ScalabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ScalabilityRatioInput { mode: string; label: string }
export interface ScalabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ScalabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ScalabilityRatioInput,
): ScalabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(scalabilityRatio({ name: "main", op: "configure", scalabilityfigures: [860, 1000, 740] })));
    lines.push(describe(scalabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(scalabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(scalabilityRatio({ name: "main", op: "configure", scalabilityfigures: [860, 1000, 740] })));
    lines.push(attempt("bad-op", () => scalabilityRatio({ name: "main", op: "peek" } as unknown as ScalabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => scalabilityRatio({ name: "main", op: "configure", scalabilityfigures: [860, 1000, 740] })));
    lines.push(attempt("query-before-configure", () => scalabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scalabilityfigures", () => scalabilityRatio({ name: "other", op: "configure", scalabilityfigures: [] } as unknown as ScalabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => scalabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ScalabilityRatioSpec)));
    lines.push(attempt("scalabilityfigures-on-query", () => scalabilityRatio({ name: "main", op: "query", scalabilityfigures: [860, 1000, 740], probe: 1 } as unknown as ScalabilityRatioSpec)));
    lines.push(attempt("secret-name", () => scalabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => scalabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ScalabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => scalabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ScalabilityRatioSpec)));
    lines.push(`clean ${describe(scalabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(scalabilityRatio({ name: "main", op: "configure", scalabilityfigures: [860, 1000, 740] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ScalabilityRatioSpec, ScalabilityRatioResult>("scalabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ScalabilityRatioSpec, ScalabilityRatioResult>("scalabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-scalabilityfigures", () =>
      trap<ScalabilityRatioSpec, ScalabilityRatioResult>("scalabilityRatio", { name: "other", op: "configure", scalabilityfigures: [] })));
    lines.push(`clean ${describe(scalabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(scalabilityRatio({ name: "main", op: "configure", scalabilityfigures: [860, 1000, 740] })));
    const g = gate({ question: "finish scalability-ratio?" });
    const status = scalabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
