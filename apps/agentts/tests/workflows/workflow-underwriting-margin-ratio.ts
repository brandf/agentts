// underwriting-margin-ratio trap test workflow (sequence 2026-12-25aq slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  underwritingMarginRatio,
  type UnderwritingMarginRatioResult,
  type UnderwritingMarginRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UnderwritingMarginRatioInput { mode: string; label: string }
export interface UnderwritingMarginRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UnderwritingMarginRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UnderwritingMarginRatioInput,
): UnderwritingMarginRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(underwritingMarginRatio({ name: "main", op: "configure", underwritingmarginfigures: [80, 1000, 50] })));
    lines.push(describe(underwritingMarginRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(underwritingMarginRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(underwritingMarginRatio({ name: "main", op: "configure", underwritingmarginfigures: [80, 1000, 50] })));
    lines.push(attempt("bad-op", () => underwritingMarginRatio({ name: "main", op: "peek" } as unknown as UnderwritingMarginRatioSpec)));
    lines.push(attempt("reconfigure", () => underwritingMarginRatio({ name: "main", op: "configure", underwritingmarginfigures: [80, 1000, 50] })));
    lines.push(attempt("query-before-configure", () => underwritingMarginRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-underwritingmarginfigures", () => underwritingMarginRatio({ name: "other", op: "configure", underwritingmarginfigures: [] } as unknown as UnderwritingMarginRatioSpec)));
    lines.push(attempt("bad-probe", () => underwritingMarginRatio({ name: "main", op: "query", probe: 0 } as unknown as UnderwritingMarginRatioSpec)));
    lines.push(attempt("underwritingmarginfigures-on-query", () => underwritingMarginRatio({ name: "main", op: "query", underwritingmarginfigures: [80, 1000, 50], probe: 1 } as unknown as UnderwritingMarginRatioSpec)));
    lines.push(attempt("secret-name", () => underwritingMarginRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => underwritingMarginRatio({ name: "main", op: "status", password: "x" } as unknown as UnderwritingMarginRatioSpec)));
    lines.push(attempt("unknown-field", () => underwritingMarginRatio({ name: "main", op: "status", retries: 3 } as unknown as UnderwritingMarginRatioSpec)));
    lines.push(`clean ${describe(underwritingMarginRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(underwritingMarginRatio({ name: "main", op: "configure", underwritingmarginfigures: [80, 1000, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UnderwritingMarginRatioSpec, UnderwritingMarginRatioResult>("underwritingMarginRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UnderwritingMarginRatioSpec, UnderwritingMarginRatioResult>("underwritingMarginRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-underwritingmarginfigures", () =>
      trap<UnderwritingMarginRatioSpec, UnderwritingMarginRatioResult>("underwritingMarginRatio", { name: "other", op: "configure", underwritingmarginfigures: [] })));
    lines.push(`clean ${describe(underwritingMarginRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(underwritingMarginRatio({ name: "main", op: "configure", underwritingmarginfigures: [80, 1000, 50] })));
    const g = gate({ question: "finish underwriting-margin-ratio?" });
    const status = underwritingMarginRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
