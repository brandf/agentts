// examinability-ratio trap test workflow (sequence 2026-12-25cp slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  examinabilityRatio,
  type ExaminabilityRatioResult,
  type ExaminabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExaminabilityRatioInput { mode: string; label: string }
export interface ExaminabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExaminabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExaminabilityRatioInput,
): ExaminabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(examinabilityRatio({ name: "main", op: "configure", examinabilityfigures: [780, 1000, 490] })));
    lines.push(describe(examinabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(examinabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(examinabilityRatio({ name: "main", op: "configure", examinabilityfigures: [780, 1000, 490] })));
    lines.push(attempt("bad-op", () => examinabilityRatio({ name: "main", op: "peek" } as unknown as ExaminabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => examinabilityRatio({ name: "main", op: "configure", examinabilityfigures: [780, 1000, 490] })));
    lines.push(attempt("query-before-configure", () => examinabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-examinabilityfigures", () => examinabilityRatio({ name: "other", op: "configure", examinabilityfigures: [] } as unknown as ExaminabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => examinabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExaminabilityRatioSpec)));
    lines.push(attempt("examinabilityfigures-on-query", () => examinabilityRatio({ name: "main", op: "query", examinabilityfigures: [780, 1000, 490], probe: 1 } as unknown as ExaminabilityRatioSpec)));
    lines.push(attempt("secret-name", () => examinabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => examinabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExaminabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => examinabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExaminabilityRatioSpec)));
    lines.push(`clean ${describe(examinabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(examinabilityRatio({ name: "main", op: "configure", examinabilityfigures: [780, 1000, 490] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExaminabilityRatioSpec, ExaminabilityRatioResult>("examinabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExaminabilityRatioSpec, ExaminabilityRatioResult>("examinabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-examinabilityfigures", () =>
      trap<ExaminabilityRatioSpec, ExaminabilityRatioResult>("examinabilityRatio", { name: "other", op: "configure", examinabilityfigures: [] })));
    lines.push(`clean ${describe(examinabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(examinabilityRatio({ name: "main", op: "configure", examinabilityfigures: [780, 1000, 490] })));
    const g = gate({ question: "finish examinability-ratio?" });
    const status = examinabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
