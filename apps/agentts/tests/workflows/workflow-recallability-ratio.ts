// recallability-ratio trap test workflow (sequence 2026-12-25cu slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  recallabilityRatio,
  type RecallabilityRatioResult,
  type RecallabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RecallabilityRatioInput { mode: string; label: string }
export interface RecallabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RecallabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RecallabilityRatioInput,
): RecallabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(recallabilityRatio({ name: "main", op: "configure", recallabilityfigures: [880, 1000, 620] })));
    lines.push(describe(recallabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(recallabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(recallabilityRatio({ name: "main", op: "configure", recallabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("bad-op", () => recallabilityRatio({ name: "main", op: "peek" } as unknown as RecallabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => recallabilityRatio({ name: "main", op: "configure", recallabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => recallabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-recallabilityfigures", () => recallabilityRatio({ name: "other", op: "configure", recallabilityfigures: [] } as unknown as RecallabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => recallabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RecallabilityRatioSpec)));
    lines.push(attempt("recallabilityfigures-on-query", () => recallabilityRatio({ name: "main", op: "query", recallabilityfigures: [880, 1000, 620], probe: 1 } as unknown as RecallabilityRatioSpec)));
    lines.push(attempt("secret-name", () => recallabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => recallabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RecallabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => recallabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RecallabilityRatioSpec)));
    lines.push(`clean ${describe(recallabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(recallabilityRatio({ name: "main", op: "configure", recallabilityfigures: [880, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RecallabilityRatioSpec, RecallabilityRatioResult>("recallabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RecallabilityRatioSpec, RecallabilityRatioResult>("recallabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-recallabilityfigures", () =>
      trap<RecallabilityRatioSpec, RecallabilityRatioResult>("recallabilityRatio", { name: "other", op: "configure", recallabilityfigures: [] })));
    lines.push(`clean ${describe(recallabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(recallabilityRatio({ name: "main", op: "configure", recallabilityfigures: [880, 1000, 620] })));
    const g = gate({ question: "finish recallability-ratio?" });
    const status = recallabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
