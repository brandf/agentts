// microwaveability-ratio trap test workflow (sequence 2026-12-25de slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  microwaveabilityRatio,
  type MicrowaveabilityRatioResult,
  type MicrowaveabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MicrowaveabilityRatioInput { mode: string; label: string }
export interface MicrowaveabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MicrowaveabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MicrowaveabilityRatioInput,
): MicrowaveabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(microwaveabilityRatio({ name: "main", op: "configure", microwaveabilityfigures: [930, 1000, 620] })));
    lines.push(describe(microwaveabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(microwaveabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(microwaveabilityRatio({ name: "main", op: "configure", microwaveabilityfigures: [930, 1000, 620] })));
    lines.push(attempt("bad-op", () => microwaveabilityRatio({ name: "main", op: "peek" } as unknown as MicrowaveabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => microwaveabilityRatio({ name: "main", op: "configure", microwaveabilityfigures: [930, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => microwaveabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-microwaveabilityfigures", () => microwaveabilityRatio({ name: "other", op: "configure", microwaveabilityfigures: [] } as unknown as MicrowaveabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => microwaveabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MicrowaveabilityRatioSpec)));
    lines.push(attempt("microwaveabilityfigures-on-query", () => microwaveabilityRatio({ name: "main", op: "query", microwaveabilityfigures: [930, 1000, 620], probe: 1 } as unknown as MicrowaveabilityRatioSpec)));
    lines.push(attempt("secret-name", () => microwaveabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => microwaveabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MicrowaveabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => microwaveabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MicrowaveabilityRatioSpec)));
    lines.push(`clean ${describe(microwaveabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(microwaveabilityRatio({ name: "main", op: "configure", microwaveabilityfigures: [930, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MicrowaveabilityRatioSpec, MicrowaveabilityRatioResult>("microwaveabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MicrowaveabilityRatioSpec, MicrowaveabilityRatioResult>("microwaveabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-microwaveabilityfigures", () =>
      trap<MicrowaveabilityRatioSpec, MicrowaveabilityRatioResult>("microwaveabilityRatio", { name: "other", op: "configure", microwaveabilityfigures: [] })));
    lines.push(`clean ${describe(microwaveabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(microwaveabilityRatio({ name: "main", op: "configure", microwaveabilityfigures: [930, 1000, 620] })));
    const g = gate({ question: "finish microwaveability-ratio?" });
    const status = microwaveabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
