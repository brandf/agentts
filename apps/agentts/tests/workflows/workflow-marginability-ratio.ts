// marginability-ratio trap test workflow (sequence 2026-12-25ch slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  marginabilityRatio,
  type MarginabilityRatioResult,
  type MarginabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MarginabilityRatioInput { mode: string; label: string }
export interface MarginabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MarginabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MarginabilityRatioInput,
): MarginabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(marginabilityRatio({ name: "main", op: "configure", marginabilityfigures: [690, 1000, 320] })));
    lines.push(describe(marginabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(marginabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(marginabilityRatio({ name: "main", op: "configure", marginabilityfigures: [690, 1000, 320] })));
    lines.push(attempt("bad-op", () => marginabilityRatio({ name: "main", op: "peek" } as unknown as MarginabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => marginabilityRatio({ name: "main", op: "configure", marginabilityfigures: [690, 1000, 320] })));
    lines.push(attempt("query-before-configure", () => marginabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-marginabilityfigures", () => marginabilityRatio({ name: "other", op: "configure", marginabilityfigures: [] } as unknown as MarginabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => marginabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MarginabilityRatioSpec)));
    lines.push(attempt("marginabilityfigures-on-query", () => marginabilityRatio({ name: "main", op: "query", marginabilityfigures: [690, 1000, 320], probe: 1 } as unknown as MarginabilityRatioSpec)));
    lines.push(attempt("secret-name", () => marginabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => marginabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MarginabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => marginabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MarginabilityRatioSpec)));
    lines.push(`clean ${describe(marginabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(marginabilityRatio({ name: "main", op: "configure", marginabilityfigures: [690, 1000, 320] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MarginabilityRatioSpec, MarginabilityRatioResult>("marginabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MarginabilityRatioSpec, MarginabilityRatioResult>("marginabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-marginabilityfigures", () =>
      trap<MarginabilityRatioSpec, MarginabilityRatioResult>("marginabilityRatio", { name: "other", op: "configure", marginabilityfigures: [] })));
    lines.push(`clean ${describe(marginabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(marginabilityRatio({ name: "main", op: "configure", marginabilityfigures: [690, 1000, 320] })));
    const g = gate({ question: "finish marginability-ratio?" });
    const status = marginabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
