// batchability-ratio trap test workflow (sequence 2026-12-25bg slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  batchabilityRatio,
  type BatchabilityRatioResult,
  type BatchabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BatchabilityRatioInput { mode: string; label: string }
export interface BatchabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BatchabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BatchabilityRatioInput,
): BatchabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(batchabilityRatio({ name: "main", op: "configure", batchabilityfigures: [730, 1000, 510] })));
    lines.push(describe(batchabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(batchabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(batchabilityRatio({ name: "main", op: "configure", batchabilityfigures: [730, 1000, 510] })));
    lines.push(attempt("bad-op", () => batchabilityRatio({ name: "main", op: "peek" } as unknown as BatchabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => batchabilityRatio({ name: "main", op: "configure", batchabilityfigures: [730, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => batchabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-batchabilityfigures", () => batchabilityRatio({ name: "other", op: "configure", batchabilityfigures: [] } as unknown as BatchabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => batchabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BatchabilityRatioSpec)));
    lines.push(attempt("batchabilityfigures-on-query", () => batchabilityRatio({ name: "main", op: "query", batchabilityfigures: [730, 1000, 510], probe: 1 } as unknown as BatchabilityRatioSpec)));
    lines.push(attempt("secret-name", () => batchabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => batchabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BatchabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => batchabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BatchabilityRatioSpec)));
    lines.push(`clean ${describe(batchabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(batchabilityRatio({ name: "main", op: "configure", batchabilityfigures: [730, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BatchabilityRatioSpec, BatchabilityRatioResult>("batchabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BatchabilityRatioSpec, BatchabilityRatioResult>("batchabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-batchabilityfigures", () =>
      trap<BatchabilityRatioSpec, BatchabilityRatioResult>("batchabilityRatio", { name: "other", op: "configure", batchabilityfigures: [] })));
    lines.push(`clean ${describe(batchabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(batchabilityRatio({ name: "main", op: "configure", batchabilityfigures: [730, 1000, 510] })));
    const g = gate({ question: "finish batchability-ratio?" });
    const status = batchabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
