// deduplicability-ratio trap test workflow (sequence 2026-12-25bh slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deduplicabilityRatio,
  type DeduplicabilityRatioResult,
  type DeduplicabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeduplicabilityRatioInput { mode: string; label: string }
export interface DeduplicabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeduplicabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeduplicabilityRatioInput,
): DeduplicabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deduplicabilityRatio({ name: "main", op: "configure", deduplicabilityfigures: [590, 1000, 370] })));
    lines.push(describe(deduplicabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deduplicabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deduplicabilityRatio({ name: "main", op: "configure", deduplicabilityfigures: [590, 1000, 370] })));
    lines.push(attempt("bad-op", () => deduplicabilityRatio({ name: "main", op: "peek" } as unknown as DeduplicabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deduplicabilityRatio({ name: "main", op: "configure", deduplicabilityfigures: [590, 1000, 370] })));
    lines.push(attempt("query-before-configure", () => deduplicabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deduplicabilityfigures", () => deduplicabilityRatio({ name: "other", op: "configure", deduplicabilityfigures: [] } as unknown as DeduplicabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deduplicabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeduplicabilityRatioSpec)));
    lines.push(attempt("deduplicabilityfigures-on-query", () => deduplicabilityRatio({ name: "main", op: "query", deduplicabilityfigures: [590, 1000, 370], probe: 1 } as unknown as DeduplicabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deduplicabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deduplicabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeduplicabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deduplicabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeduplicabilityRatioSpec)));
    lines.push(`clean ${describe(deduplicabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deduplicabilityRatio({ name: "main", op: "configure", deduplicabilityfigures: [590, 1000, 370] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeduplicabilityRatioSpec, DeduplicabilityRatioResult>("deduplicabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeduplicabilityRatioSpec, DeduplicabilityRatioResult>("deduplicabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deduplicabilityfigures", () =>
      trap<DeduplicabilityRatioSpec, DeduplicabilityRatioResult>("deduplicabilityRatio", { name: "other", op: "configure", deduplicabilityfigures: [] })));
    lines.push(`clean ${describe(deduplicabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deduplicabilityRatio({ name: "main", op: "configure", deduplicabilityfigures: [590, 1000, 370] })));
    const g = gate({ question: "finish deduplicability-ratio?" });
    const status = deduplicabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
