// quote-conversion-ratio trap test workflow (sequence 2026-12-25at slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quoteConversionRatio,
  type QuoteConversionRatioResult,
  type QuoteConversionRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuoteConversionRatioInput { mode: string; label: string }
export interface QuoteConversionRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuoteConversionRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuoteConversionRatioInput,
): QuoteConversionRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quoteConversionRatio({ name: "main", op: "configure", quoteconversionfigures: [260, 1000, 190] })));
    lines.push(describe(quoteConversionRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(quoteConversionRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quoteConversionRatio({ name: "main", op: "configure", quoteconversionfigures: [260, 1000, 190] })));
    lines.push(attempt("bad-op", () => quoteConversionRatio({ name: "main", op: "peek" } as unknown as QuoteConversionRatioSpec)));
    lines.push(attempt("reconfigure", () => quoteConversionRatio({ name: "main", op: "configure", quoteconversionfigures: [260, 1000, 190] })));
    lines.push(attempt("query-before-configure", () => quoteConversionRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-quoteconversionfigures", () => quoteConversionRatio({ name: "other", op: "configure", quoteconversionfigures: [] } as unknown as QuoteConversionRatioSpec)));
    lines.push(attempt("bad-probe", () => quoteConversionRatio({ name: "main", op: "query", probe: 0 } as unknown as QuoteConversionRatioSpec)));
    lines.push(attempt("quoteconversionfigures-on-query", () => quoteConversionRatio({ name: "main", op: "query", quoteconversionfigures: [260, 1000, 190], probe: 1 } as unknown as QuoteConversionRatioSpec)));
    lines.push(attempt("secret-name", () => quoteConversionRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quoteConversionRatio({ name: "main", op: "status", password: "x" } as unknown as QuoteConversionRatioSpec)));
    lines.push(attempt("unknown-field", () => quoteConversionRatio({ name: "main", op: "status", retries: 3 } as unknown as QuoteConversionRatioSpec)));
    lines.push(`clean ${describe(quoteConversionRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quoteConversionRatio({ name: "main", op: "configure", quoteconversionfigures: [260, 1000, 190] })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuoteConversionRatioSpec, QuoteConversionRatioResult>("quoteConversionRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuoteConversionRatioSpec, QuoteConversionRatioResult>("quoteConversionRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-quoteconversionfigures", () =>
      trap<QuoteConversionRatioSpec, QuoteConversionRatioResult>("quoteConversionRatio", { name: "other", op: "configure", quoteconversionfigures: [] })));
    lines.push(`clean ${describe(quoteConversionRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quoteConversionRatio({ name: "main", op: "configure", quoteconversionfigures: [260, 1000, 190] })));
    const g = gate({ question: "finish quote-conversion-ratio?" });
    const status = quoteConversionRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
