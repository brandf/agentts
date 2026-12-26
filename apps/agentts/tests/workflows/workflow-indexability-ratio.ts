// indexability-ratio trap test workflow (sequence 2026-12-25bh slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  indexabilityRatio,
  type IndexabilityRatioResult,
  type IndexabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IndexabilityRatioInput { mode: string; label: string }
export interface IndexabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IndexabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IndexabilityRatioInput,
): IndexabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(indexabilityRatio({ name: "main", op: "configure", indexabilityfigures: [880, 1000, 660] })));
    lines.push(describe(indexabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(indexabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(indexabilityRatio({ name: "main", op: "configure", indexabilityfigures: [880, 1000, 660] })));
    lines.push(attempt("bad-op", () => indexabilityRatio({ name: "main", op: "peek" } as unknown as IndexabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => indexabilityRatio({ name: "main", op: "configure", indexabilityfigures: [880, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => indexabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-indexabilityfigures", () => indexabilityRatio({ name: "other", op: "configure", indexabilityfigures: [] } as unknown as IndexabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => indexabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as IndexabilityRatioSpec)));
    lines.push(attempt("indexabilityfigures-on-query", () => indexabilityRatio({ name: "main", op: "query", indexabilityfigures: [880, 1000, 660], probe: 1 } as unknown as IndexabilityRatioSpec)));
    lines.push(attempt("secret-name", () => indexabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => indexabilityRatio({ name: "main", op: "status", password: "x" } as unknown as IndexabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => indexabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as IndexabilityRatioSpec)));
    lines.push(`clean ${describe(indexabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(indexabilityRatio({ name: "main", op: "configure", indexabilityfigures: [880, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<IndexabilityRatioSpec, IndexabilityRatioResult>("indexabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IndexabilityRatioSpec, IndexabilityRatioResult>("indexabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-indexabilityfigures", () =>
      trap<IndexabilityRatioSpec, IndexabilityRatioResult>("indexabilityRatio", { name: "other", op: "configure", indexabilityfigures: [] })));
    lines.push(`clean ${describe(indexabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(indexabilityRatio({ name: "main", op: "configure", indexabilityfigures: [880, 1000, 660] })));
    const g = gate({ question: "finish indexability-ratio?" });
    const status = indexabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
