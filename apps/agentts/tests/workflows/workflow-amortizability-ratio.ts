// amortizability-ratio trap test workflow (sequence 2026-12-25cm slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  amortizabilityRatio,
  type AmortizabilityRatioResult,
  type AmortizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AmortizabilityRatioInput { mode: string; label: string }
export interface AmortizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AmortizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AmortizabilityRatioInput,
): AmortizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(amortizabilityRatio({ name: "main", op: "configure", amortizabilityfigures: [870, 1000, 620] })));
    lines.push(describe(amortizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(amortizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(amortizabilityRatio({ name: "main", op: "configure", amortizabilityfigures: [870, 1000, 620] })));
    lines.push(attempt("bad-op", () => amortizabilityRatio({ name: "main", op: "peek" } as unknown as AmortizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => amortizabilityRatio({ name: "main", op: "configure", amortizabilityfigures: [870, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => amortizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-amortizabilityfigures", () => amortizabilityRatio({ name: "other", op: "configure", amortizabilityfigures: [] } as unknown as AmortizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => amortizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AmortizabilityRatioSpec)));
    lines.push(attempt("amortizabilityfigures-on-query", () => amortizabilityRatio({ name: "main", op: "query", amortizabilityfigures: [870, 1000, 620], probe: 1 } as unknown as AmortizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => amortizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => amortizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AmortizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => amortizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AmortizabilityRatioSpec)));
    lines.push(`clean ${describe(amortizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(amortizabilityRatio({ name: "main", op: "configure", amortizabilityfigures: [870, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AmortizabilityRatioSpec, AmortizabilityRatioResult>("amortizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AmortizabilityRatioSpec, AmortizabilityRatioResult>("amortizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-amortizabilityfigures", () =>
      trap<AmortizabilityRatioSpec, AmortizabilityRatioResult>("amortizabilityRatio", { name: "other", op: "configure", amortizabilityfigures: [] })));
    lines.push(`clean ${describe(amortizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(amortizabilityRatio({ name: "main", op: "configure", amortizabilityfigures: [870, 1000, 620] })));
    const g = gate({ question: "finish amortizability-ratio?" });
    const status = amortizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
