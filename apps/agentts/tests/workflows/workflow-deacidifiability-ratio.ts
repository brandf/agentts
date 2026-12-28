// deacidifiability-ratio trap test workflow (sequence 2026-12-25cx slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deacidifiabilityRatio,
  type DeacidifiabilityRatioResult,
  type DeacidifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeacidifiabilityRatioInput { mode: string; label: string }
export interface DeacidifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeacidifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeacidifiabilityRatioInput,
): DeacidifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deacidifiabilityRatio({ name: "main", op: "configure", deacidifiabilityfigures: [540, 1000, 210] })));
    lines.push(describe(deacidifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deacidifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deacidifiabilityRatio({ name: "main", op: "configure", deacidifiabilityfigures: [540, 1000, 210] })));
    lines.push(attempt("bad-op", () => deacidifiabilityRatio({ name: "main", op: "peek" } as unknown as DeacidifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deacidifiabilityRatio({ name: "main", op: "configure", deacidifiabilityfigures: [540, 1000, 210] })));
    lines.push(attempt("query-before-configure", () => deacidifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deacidifiabilityfigures", () => deacidifiabilityRatio({ name: "other", op: "configure", deacidifiabilityfigures: [] } as unknown as DeacidifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deacidifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeacidifiabilityRatioSpec)));
    lines.push(attempt("deacidifiabilityfigures-on-query", () => deacidifiabilityRatio({ name: "main", op: "query", deacidifiabilityfigures: [540, 1000, 210], probe: 1 } as unknown as DeacidifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deacidifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deacidifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeacidifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deacidifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeacidifiabilityRatioSpec)));
    lines.push(`clean ${describe(deacidifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deacidifiabilityRatio({ name: "main", op: "configure", deacidifiabilityfigures: [540, 1000, 210] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeacidifiabilityRatioSpec, DeacidifiabilityRatioResult>("deacidifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeacidifiabilityRatioSpec, DeacidifiabilityRatioResult>("deacidifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deacidifiabilityfigures", () =>
      trap<DeacidifiabilityRatioSpec, DeacidifiabilityRatioResult>("deacidifiabilityRatio", { name: "other", op: "configure", deacidifiabilityfigures: [] })));
    lines.push(`clean ${describe(deacidifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deacidifiabilityRatio({ name: "main", op: "configure", deacidifiabilityfigures: [540, 1000, 210] })));
    const g = gate({ question: "finish deacidifiability-ratio?" });
    const status = deacidifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
