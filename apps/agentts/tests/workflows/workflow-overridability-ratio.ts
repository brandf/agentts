// overridability-ratio trap test workflow (sequence 2026-12-25bz slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  overridabilityRatio,
  type OverridabilityRatioResult,
  type OverridabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OverridabilityRatioInput { mode: string; label: string }
export interface OverridabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OverridabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OverridabilityRatioInput,
): OverridabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(overridabilityRatio({ name: "main", op: "configure", overridabilityfigures: [710, 1000, 430] })));
    lines.push(describe(overridabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(overridabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(overridabilityRatio({ name: "main", op: "configure", overridabilityfigures: [710, 1000, 430] })));
    lines.push(attempt("bad-op", () => overridabilityRatio({ name: "main", op: "peek" } as unknown as OverridabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => overridabilityRatio({ name: "main", op: "configure", overridabilityfigures: [710, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => overridabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-overridabilityfigures", () => overridabilityRatio({ name: "other", op: "configure", overridabilityfigures: [] } as unknown as OverridabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => overridabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as OverridabilityRatioSpec)));
    lines.push(attempt("overridabilityfigures-on-query", () => overridabilityRatio({ name: "main", op: "query", overridabilityfigures: [710, 1000, 430], probe: 1 } as unknown as OverridabilityRatioSpec)));
    lines.push(attempt("secret-name", () => overridabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => overridabilityRatio({ name: "main", op: "status", password: "x" } as unknown as OverridabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => overridabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as OverridabilityRatioSpec)));
    lines.push(`clean ${describe(overridabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(overridabilityRatio({ name: "main", op: "configure", overridabilityfigures: [710, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OverridabilityRatioSpec, OverridabilityRatioResult>("overridabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OverridabilityRatioSpec, OverridabilityRatioResult>("overridabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-overridabilityfigures", () =>
      trap<OverridabilityRatioSpec, OverridabilityRatioResult>("overridabilityRatio", { name: "other", op: "configure", overridabilityfigures: [] })));
    lines.push(`clean ${describe(overridabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(overridabilityRatio({ name: "main", op: "configure", overridabilityfigures: [710, 1000, 430] })));
    const g = gate({ question: "finish overridability-ratio?" });
    const status = overridabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
