// vestability-ratio trap test workflow (sequence 2026-12-25ci slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  vestabilityRatio,
  type VestabilityRatioResult,
  type VestabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VestabilityRatioInput { mode: string; label: string }
export interface VestabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VestabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: VestabilityRatioInput,
): VestabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(vestabilityRatio({ name: "main", op: "configure", vestabilityfigures: [690, 1000, 380] })));
    lines.push(describe(vestabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(vestabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(vestabilityRatio({ name: "main", op: "configure", vestabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("bad-op", () => vestabilityRatio({ name: "main", op: "peek" } as unknown as VestabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => vestabilityRatio({ name: "main", op: "configure", vestabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => vestabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-vestabilityfigures", () => vestabilityRatio({ name: "other", op: "configure", vestabilityfigures: [] } as unknown as VestabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => vestabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as VestabilityRatioSpec)));
    lines.push(attempt("vestabilityfigures-on-query", () => vestabilityRatio({ name: "main", op: "query", vestabilityfigures: [690, 1000, 380], probe: 1 } as unknown as VestabilityRatioSpec)));
    lines.push(attempt("secret-name", () => vestabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => vestabilityRatio({ name: "main", op: "status", password: "x" } as unknown as VestabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => vestabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as VestabilityRatioSpec)));
    lines.push(`clean ${describe(vestabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(vestabilityRatio({ name: "main", op: "configure", vestabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<VestabilityRatioSpec, VestabilityRatioResult>("vestabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VestabilityRatioSpec, VestabilityRatioResult>("vestabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-vestabilityfigures", () =>
      trap<VestabilityRatioSpec, VestabilityRatioResult>("vestabilityRatio", { name: "other", op: "configure", vestabilityfigures: [] })));
    lines.push(`clean ${describe(vestabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(vestabilityRatio({ name: "main", op: "configure", vestabilityfigures: [690, 1000, 380] })));
    const g = gate({ question: "finish vestability-ratio?" });
    const status = vestabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
