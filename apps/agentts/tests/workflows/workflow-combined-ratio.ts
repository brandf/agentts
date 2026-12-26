// combined-ratio trap test workflow (sequence 2026-12-25ap slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  combinedRatio,
  type CombinedRatioResult,
  type CombinedRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CombinedRatioInput { mode: string; label: string }
export interface CombinedRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CombinedRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CombinedRatioInput,
): CombinedRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(combinedRatio({ name: "main", op: "configure", combinedfigures: [950, 1000, 650] })));
    lines.push(describe(combinedRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(combinedRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(combinedRatio({ name: "main", op: "configure", combinedfigures: [950, 1000, 650] })));
    lines.push(attempt("bad-op", () => combinedRatio({ name: "main", op: "peek" } as unknown as CombinedRatioSpec)));
    lines.push(attempt("reconfigure", () => combinedRatio({ name: "main", op: "configure", combinedfigures: [950, 1000, 650] })));
    lines.push(attempt("query-before-configure", () => combinedRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-combinedfigures", () => combinedRatio({ name: "other", op: "configure", combinedfigures: [] } as unknown as CombinedRatioSpec)));
    lines.push(attempt("bad-probe", () => combinedRatio({ name: "main", op: "query", probe: 0 } as unknown as CombinedRatioSpec)));
    lines.push(attempt("combinedfigures-on-query", () => combinedRatio({ name: "main", op: "query", combinedfigures: [950, 1000, 650], probe: 1 } as unknown as CombinedRatioSpec)));
    lines.push(attempt("secret-name", () => combinedRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => combinedRatio({ name: "main", op: "status", password: "x" } as unknown as CombinedRatioSpec)));
    lines.push(attempt("unknown-field", () => combinedRatio({ name: "main", op: "status", retries: 3 } as unknown as CombinedRatioSpec)));
    lines.push(`clean ${describe(combinedRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(combinedRatio({ name: "main", op: "configure", combinedfigures: [950, 1000, 650] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CombinedRatioSpec, CombinedRatioResult>("combinedRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CombinedRatioSpec, CombinedRatioResult>("combinedRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-combinedfigures", () =>
      trap<CombinedRatioSpec, CombinedRatioResult>("combinedRatio", { name: "other", op: "configure", combinedfigures: [] })));
    lines.push(`clean ${describe(combinedRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(combinedRatio({ name: "main", op: "configure", combinedfigures: [950, 1000, 650] })));
    const g = gate({ question: "finish combined-ratio?" });
    const status = combinedRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
