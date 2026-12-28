// reconciliability-ratio trap test workflow (sequence 2026-12-25cn slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reconciliabilityRatio,
  type ReconciliabilityRatioResult,
  type ReconciliabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReconciliabilityRatioInput { mode: string; label: string }
export interface ReconciliabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReconciliabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReconciliabilityRatioInput,
): ReconciliabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reconciliabilityRatio({ name: "main", op: "configure", reconciliabilityfigures: [890, 1000, 640] })));
    lines.push(describe(reconciliabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reconciliabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reconciliabilityRatio({ name: "main", op: "configure", reconciliabilityfigures: [890, 1000, 640] })));
    lines.push(attempt("bad-op", () => reconciliabilityRatio({ name: "main", op: "peek" } as unknown as ReconciliabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reconciliabilityRatio({ name: "main", op: "configure", reconciliabilityfigures: [890, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => reconciliabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reconciliabilityfigures", () => reconciliabilityRatio({ name: "other", op: "configure", reconciliabilityfigures: [] } as unknown as ReconciliabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reconciliabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReconciliabilityRatioSpec)));
    lines.push(attempt("reconciliabilityfigures-on-query", () => reconciliabilityRatio({ name: "main", op: "query", reconciliabilityfigures: [890, 1000, 640], probe: 1 } as unknown as ReconciliabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reconciliabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reconciliabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReconciliabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reconciliabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReconciliabilityRatioSpec)));
    lines.push(`clean ${describe(reconciliabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reconciliabilityRatio({ name: "main", op: "configure", reconciliabilityfigures: [890, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReconciliabilityRatioSpec, ReconciliabilityRatioResult>("reconciliabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReconciliabilityRatioSpec, ReconciliabilityRatioResult>("reconciliabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reconciliabilityfigures", () =>
      trap<ReconciliabilityRatioSpec, ReconciliabilityRatioResult>("reconciliabilityRatio", { name: "other", op: "configure", reconciliabilityfigures: [] })));
    lines.push(`clean ${describe(reconciliabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reconciliabilityRatio({ name: "main", op: "configure", reconciliabilityfigures: [890, 1000, 640] })));
    const g = gate({ question: "finish reconciliability-ratio?" });
    const status = reconciliabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
