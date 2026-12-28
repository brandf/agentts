// demonstrability-ratio trap test workflow (sequence 2026-12-25co slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  demonstrabilityRatio,
  type DemonstrabilityRatioResult,
  type DemonstrabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DemonstrabilityRatioInput { mode: string; label: string }
export interface DemonstrabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DemonstrabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DemonstrabilityRatioInput,
): DemonstrabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(demonstrabilityRatio({ name: "main", op: "configure", demonstrabilityfigures: [720, 1000, 450] })));
    lines.push(describe(demonstrabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(demonstrabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(demonstrabilityRatio({ name: "main", op: "configure", demonstrabilityfigures: [720, 1000, 450] })));
    lines.push(attempt("bad-op", () => demonstrabilityRatio({ name: "main", op: "peek" } as unknown as DemonstrabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => demonstrabilityRatio({ name: "main", op: "configure", demonstrabilityfigures: [720, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => demonstrabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-demonstrabilityfigures", () => demonstrabilityRatio({ name: "other", op: "configure", demonstrabilityfigures: [] } as unknown as DemonstrabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => demonstrabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DemonstrabilityRatioSpec)));
    lines.push(attempt("demonstrabilityfigures-on-query", () => demonstrabilityRatio({ name: "main", op: "query", demonstrabilityfigures: [720, 1000, 450], probe: 1 } as unknown as DemonstrabilityRatioSpec)));
    lines.push(attempt("secret-name", () => demonstrabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => demonstrabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DemonstrabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => demonstrabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DemonstrabilityRatioSpec)));
    lines.push(`clean ${describe(demonstrabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(demonstrabilityRatio({ name: "main", op: "configure", demonstrabilityfigures: [720, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DemonstrabilityRatioSpec, DemonstrabilityRatioResult>("demonstrabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DemonstrabilityRatioSpec, DemonstrabilityRatioResult>("demonstrabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-demonstrabilityfigures", () =>
      trap<DemonstrabilityRatioSpec, DemonstrabilityRatioResult>("demonstrabilityRatio", { name: "other", op: "configure", demonstrabilityfigures: [] })));
    lines.push(`clean ${describe(demonstrabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(demonstrabilityRatio({ name: "main", op: "configure", demonstrabilityfigures: [720, 1000, 450] })));
    const g = gate({ question: "finish demonstrability-ratio?" });
    const status = demonstrabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
