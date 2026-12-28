// digitizability-ratio trap test workflow (sequence 2026-12-25cw slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  digitizabilityRatio,
  type DigitizabilityRatioResult,
  type DigitizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DigitizabilityRatioInput { mode: string; label: string }
export interface DigitizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DigitizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DigitizabilityRatioInput,
): DigitizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(digitizabilityRatio({ name: "main", op: "configure", digitizabilityfigures: [830, 1000, 520] })));
    lines.push(describe(digitizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(digitizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(digitizabilityRatio({ name: "main", op: "configure", digitizabilityfigures: [830, 1000, 520] })));
    lines.push(attempt("bad-op", () => digitizabilityRatio({ name: "main", op: "peek" } as unknown as DigitizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => digitizabilityRatio({ name: "main", op: "configure", digitizabilityfigures: [830, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => digitizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-digitizabilityfigures", () => digitizabilityRatio({ name: "other", op: "configure", digitizabilityfigures: [] } as unknown as DigitizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => digitizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DigitizabilityRatioSpec)));
    lines.push(attempt("digitizabilityfigures-on-query", () => digitizabilityRatio({ name: "main", op: "query", digitizabilityfigures: [830, 1000, 520], probe: 1 } as unknown as DigitizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => digitizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => digitizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DigitizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => digitizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DigitizabilityRatioSpec)));
    lines.push(`clean ${describe(digitizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(digitizabilityRatio({ name: "main", op: "configure", digitizabilityfigures: [830, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DigitizabilityRatioSpec, DigitizabilityRatioResult>("digitizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DigitizabilityRatioSpec, DigitizabilityRatioResult>("digitizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-digitizabilityfigures", () =>
      trap<DigitizabilityRatioSpec, DigitizabilityRatioResult>("digitizabilityRatio", { name: "other", op: "configure", digitizabilityfigures: [] })));
    lines.push(`clean ${describe(digitizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(digitizabilityRatio({ name: "main", op: "configure", digitizabilityfigures: [830, 1000, 520] })));
    const g = gate({ question: "finish digitizability-ratio?" });
    const status = digitizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
