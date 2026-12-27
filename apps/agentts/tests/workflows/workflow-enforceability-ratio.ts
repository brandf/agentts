// enforceability-ratio trap test workflow (sequence 2026-12-25cc slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  enforceabilityRatio,
  type EnforceabilityRatioResult,
  type EnforceabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EnforceabilityRatioInput { mode: string; label: string }
export interface EnforceabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EnforceabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EnforceabilityRatioInput,
): EnforceabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(enforceabilityRatio({ name: "main", op: "configure", enforceabilityfigures: [890, 1000, 610] })));
    lines.push(describe(enforceabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(enforceabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(enforceabilityRatio({ name: "main", op: "configure", enforceabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("bad-op", () => enforceabilityRatio({ name: "main", op: "peek" } as unknown as EnforceabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => enforceabilityRatio({ name: "main", op: "configure", enforceabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => enforceabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-enforceabilityfigures", () => enforceabilityRatio({ name: "other", op: "configure", enforceabilityfigures: [] } as unknown as EnforceabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => enforceabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as EnforceabilityRatioSpec)));
    lines.push(attempt("enforceabilityfigures-on-query", () => enforceabilityRatio({ name: "main", op: "query", enforceabilityfigures: [890, 1000, 610], probe: 1 } as unknown as EnforceabilityRatioSpec)));
    lines.push(attempt("secret-name", () => enforceabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => enforceabilityRatio({ name: "main", op: "status", password: "x" } as unknown as EnforceabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => enforceabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as EnforceabilityRatioSpec)));
    lines.push(`clean ${describe(enforceabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(enforceabilityRatio({ name: "main", op: "configure", enforceabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EnforceabilityRatioSpec, EnforceabilityRatioResult>("enforceabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EnforceabilityRatioSpec, EnforceabilityRatioResult>("enforceabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-enforceabilityfigures", () =>
      trap<EnforceabilityRatioSpec, EnforceabilityRatioResult>("enforceabilityRatio", { name: "other", op: "configure", enforceabilityfigures: [] })));
    lines.push(`clean ${describe(enforceabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(enforceabilityRatio({ name: "main", op: "configure", enforceabilityfigures: [890, 1000, 610] })));
    const g = gate({ question: "finish enforceability-ratio?" });
    const status = enforceabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
