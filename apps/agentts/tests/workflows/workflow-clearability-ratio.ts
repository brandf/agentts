// clearability-ratio trap test workflow (sequence 2026-12-25cl slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  clearabilityRatio,
  type ClearabilityRatioResult,
  type ClearabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ClearabilityRatioInput { mode: string; label: string }
export interface ClearabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ClearabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ClearabilityRatioInput,
): ClearabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(clearabilityRatio({ name: "main", op: "configure", clearabilityfigures: [790, 1000, 520] })));
    lines.push(describe(clearabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(clearabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(clearabilityRatio({ name: "main", op: "configure", clearabilityfigures: [790, 1000, 520] })));
    lines.push(attempt("bad-op", () => clearabilityRatio({ name: "main", op: "peek" } as unknown as ClearabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => clearabilityRatio({ name: "main", op: "configure", clearabilityfigures: [790, 1000, 520] })));
    lines.push(attempt("query-before-configure", () => clearabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-clearabilityfigures", () => clearabilityRatio({ name: "other", op: "configure", clearabilityfigures: [] } as unknown as ClearabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => clearabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ClearabilityRatioSpec)));
    lines.push(attempt("clearabilityfigures-on-query", () => clearabilityRatio({ name: "main", op: "query", clearabilityfigures: [790, 1000, 520], probe: 1 } as unknown as ClearabilityRatioSpec)));
    lines.push(attempt("secret-name", () => clearabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => clearabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ClearabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => clearabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ClearabilityRatioSpec)));
    lines.push(`clean ${describe(clearabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(clearabilityRatio({ name: "main", op: "configure", clearabilityfigures: [790, 1000, 520] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ClearabilityRatioSpec, ClearabilityRatioResult>("clearabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ClearabilityRatioSpec, ClearabilityRatioResult>("clearabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-clearabilityfigures", () =>
      trap<ClearabilityRatioSpec, ClearabilityRatioResult>("clearabilityRatio", { name: "other", op: "configure", clearabilityfigures: [] })));
    lines.push(`clean ${describe(clearabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(clearabilityRatio({ name: "main", op: "configure", clearabilityfigures: [790, 1000, 520] })));
    const g = gate({ question: "finish clearability-ratio?" });
    const status = clearabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
