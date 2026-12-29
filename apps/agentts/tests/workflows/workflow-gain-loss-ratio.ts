// gain-loss-ratio trap test workflow (sequence 2026-12-29c slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gainLossRatio,
  type GainLossRatioResult,
  type GainLossRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GainLossRatioInput { mode: string; label: string }
export interface GainLossRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GainLossRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GainLossRatioInput,
): GainLossRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gainLossRatio({ name: "main", op: "configure", gainlossfigures: [0.12, 0.04] })));
    lines.push(describe(gainLossRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gainLossRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gainLossRatio({ name: "main", op: "configure", gainlossfigures: [0.12, 0.04] })));
    lines.push(attempt("bad-op", () => gainLossRatio({ name: "main", op: "peek" } as unknown as GainLossRatioSpec)));
    lines.push(attempt("reconfigure", () => gainLossRatio({ name: "main", op: "configure", gainlossfigures: [0.12, 0.04] })));
    lines.push(attempt("query-before-configure", () => gainLossRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-gainlossfigures", () => gainLossRatio({ name: "other", op: "configure", gainlossfigures: [] } as unknown as GainLossRatioSpec)));
    lines.push(attempt("bad-probe", () => gainLossRatio({ name: "main", op: "query", probe: 0 } as unknown as GainLossRatioSpec)));
    lines.push(attempt("gainlossfigures-on-query", () => gainLossRatio({ name: "main", op: "query", gainlossfigures: [0.12, 0.04], probe: 1 } as unknown as GainLossRatioSpec)));
    lines.push(attempt("secret-name", () => gainLossRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gainLossRatio({ name: "main", op: "status", password: "x" } as unknown as GainLossRatioSpec)));
    lines.push(attempt("unknown-field", () => gainLossRatio({ name: "main", op: "status", retries: 3 } as unknown as GainLossRatioSpec)));
    lines.push(`clean ${describe(gainLossRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gainLossRatio({ name: "main", op: "configure", gainlossfigures: [0.12, 0.04] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GainLossRatioSpec, GainLossRatioResult>("gainLossRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GainLossRatioSpec, GainLossRatioResult>("gainLossRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-gainlossfigures", () =>
      trap<GainLossRatioSpec, GainLossRatioResult>("gainLossRatio", { name: "other", op: "configure", gainlossfigures: [] })));
    lines.push(`clean ${describe(gainLossRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gainLossRatio({ name: "main", op: "configure", gainlossfigures: [0.12, 0.04] })));
    const g = gate({ question: "finish gain-loss-ratio?" });
    const status = gainLossRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
