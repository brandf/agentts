// diffability-ratio trap test workflow (sequence 2026-12-25bs slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  diffabilityRatio,
  type DiffabilityRatioResult,
  type DiffabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiffabilityRatioInput { mode: string; label: string }
export interface DiffabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiffabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiffabilityRatioInput,
): DiffabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(diffabilityRatio({ name: "main", op: "configure", diffabilityfigures: [870, 1000, 560] })));
    lines.push(describe(diffabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(diffabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diffabilityRatio({ name: "main", op: "configure", diffabilityfigures: [870, 1000, 560] })));
    lines.push(attempt("bad-op", () => diffabilityRatio({ name: "main", op: "peek" } as unknown as DiffabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => diffabilityRatio({ name: "main", op: "configure", diffabilityfigures: [870, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => diffabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-diffabilityfigures", () => diffabilityRatio({ name: "other", op: "configure", diffabilityfigures: [] } as unknown as DiffabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => diffabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DiffabilityRatioSpec)));
    lines.push(attempt("diffabilityfigures-on-query", () => diffabilityRatio({ name: "main", op: "query", diffabilityfigures: [870, 1000, 560], probe: 1 } as unknown as DiffabilityRatioSpec)));
    lines.push(attempt("secret-name", () => diffabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => diffabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DiffabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => diffabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DiffabilityRatioSpec)));
    lines.push(`clean ${describe(diffabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diffabilityRatio({ name: "main", op: "configure", diffabilityfigures: [870, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiffabilityRatioSpec, DiffabilityRatioResult>("diffabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiffabilityRatioSpec, DiffabilityRatioResult>("diffabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-diffabilityfigures", () =>
      trap<DiffabilityRatioSpec, DiffabilityRatioResult>("diffabilityRatio", { name: "other", op: "configure", diffabilityfigures: [] })));
    lines.push(`clean ${describe(diffabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diffabilityRatio({ name: "main", op: "configure", diffabilityfigures: [870, 1000, 560] })));
    const g = gate({ question: "finish diffability-ratio?" });
    const status = diffabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
