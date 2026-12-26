// pivotability-ratio trap test workflow (sequence 2026-12-25bi slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pivotabilityRatio,
  type PivotabilityRatioResult,
  type PivotabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PivotabilityRatioInput { mode: string; label: string }
export interface PivotabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PivotabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PivotabilityRatioInput,
): PivotabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pivotabilityRatio({ name: "main", op: "configure", pivotabilityfigures: [630, 1000, 410] })));
    lines.push(describe(pivotabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pivotabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pivotabilityRatio({ name: "main", op: "configure", pivotabilityfigures: [630, 1000, 410] })));
    lines.push(attempt("bad-op", () => pivotabilityRatio({ name: "main", op: "peek" } as unknown as PivotabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => pivotabilityRatio({ name: "main", op: "configure", pivotabilityfigures: [630, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => pivotabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pivotabilityfigures", () => pivotabilityRatio({ name: "other", op: "configure", pivotabilityfigures: [] } as unknown as PivotabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => pivotabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PivotabilityRatioSpec)));
    lines.push(attempt("pivotabilityfigures-on-query", () => pivotabilityRatio({ name: "main", op: "query", pivotabilityfigures: [630, 1000, 410], probe: 1 } as unknown as PivotabilityRatioSpec)));
    lines.push(attempt("secret-name", () => pivotabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pivotabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PivotabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => pivotabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PivotabilityRatioSpec)));
    lines.push(`clean ${describe(pivotabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pivotabilityRatio({ name: "main", op: "configure", pivotabilityfigures: [630, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PivotabilityRatioSpec, PivotabilityRatioResult>("pivotabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PivotabilityRatioSpec, PivotabilityRatioResult>("pivotabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pivotabilityfigures", () =>
      trap<PivotabilityRatioSpec, PivotabilityRatioResult>("pivotabilityRatio", { name: "other", op: "configure", pivotabilityfigures: [] })));
    lines.push(`clean ${describe(pivotabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pivotabilityRatio({ name: "main", op: "configure", pivotabilityfigures: [630, 1000, 410] })));
    const g = gate({ question: "finish pivotability-ratio?" });
    const status = pivotabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
