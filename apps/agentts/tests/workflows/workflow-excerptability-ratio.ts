// excerptability-ratio trap test workflow (sequence 2026-12-25ct slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  excerptabilityRatio,
  type ExcerptabilityRatioResult,
  type ExcerptabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExcerptabilityRatioInput { mode: string; label: string }
export interface ExcerptabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExcerptabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExcerptabilityRatioInput,
): ExcerptabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(excerptabilityRatio({ name: "main", op: "configure", excerptabilityfigures: [640, 1000, 300] })));
    lines.push(describe(excerptabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(excerptabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(excerptabilityRatio({ name: "main", op: "configure", excerptabilityfigures: [640, 1000, 300] })));
    lines.push(attempt("bad-op", () => excerptabilityRatio({ name: "main", op: "peek" } as unknown as ExcerptabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => excerptabilityRatio({ name: "main", op: "configure", excerptabilityfigures: [640, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => excerptabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-excerptabilityfigures", () => excerptabilityRatio({ name: "other", op: "configure", excerptabilityfigures: [] } as unknown as ExcerptabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => excerptabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ExcerptabilityRatioSpec)));
    lines.push(attempt("excerptabilityfigures-on-query", () => excerptabilityRatio({ name: "main", op: "query", excerptabilityfigures: [640, 1000, 300], probe: 1 } as unknown as ExcerptabilityRatioSpec)));
    lines.push(attempt("secret-name", () => excerptabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => excerptabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ExcerptabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => excerptabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ExcerptabilityRatioSpec)));
    lines.push(`clean ${describe(excerptabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(excerptabilityRatio({ name: "main", op: "configure", excerptabilityfigures: [640, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExcerptabilityRatioSpec, ExcerptabilityRatioResult>("excerptabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExcerptabilityRatioSpec, ExcerptabilityRatioResult>("excerptabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-excerptabilityfigures", () =>
      trap<ExcerptabilityRatioSpec, ExcerptabilityRatioResult>("excerptabilityRatio", { name: "other", op: "configure", excerptabilityfigures: [] })));
    lines.push(`clean ${describe(excerptabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(excerptabilityRatio({ name: "main", op: "configure", excerptabilityfigures: [640, 1000, 300] })));
    const g = gate({ question: "finish excerptability-ratio?" });
    const status = excerptabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
