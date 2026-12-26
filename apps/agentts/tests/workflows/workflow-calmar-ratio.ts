// calmar-ratio trap test workflow (sequence 2026-12-25ab slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  calmarRatio,
  type CalmarRatioResult,
  type CalmarRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CalmarRatioInput { mode: string; label: string }
export interface CalmarRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CalmarRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CalmarRatioInput,
): CalmarRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(calmarRatio({ name: "main", op: "configure", drawdown: [0.18, 0.03, 0.25] })));
    lines.push(describe(calmarRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(calmarRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(calmarRatio({ name: "main", op: "configure", drawdown: [0.18, 0.03, 0.25] })));
    lines.push(attempt("bad-op", () => calmarRatio({ name: "main", op: "peek" } as unknown as CalmarRatioSpec)));
    lines.push(attempt("reconfigure", () => calmarRatio({ name: "main", op: "configure", drawdown: [0.18, 0.03, 0.25] })));
    lines.push(attempt("query-before-configure", () => calmarRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-drawdown", () => calmarRatio({ name: "other", op: "configure", drawdown: [] } as unknown as CalmarRatioSpec)));
    lines.push(attempt("bad-probe", () => calmarRatio({ name: "main", op: "query", probe: 0 } as unknown as CalmarRatioSpec)));
    lines.push(attempt("drawdown-on-query", () => calmarRatio({ name: "main", op: "query", drawdown: [0.18, 0.03, 0.25], probe: 1 } as unknown as CalmarRatioSpec)));
    lines.push(attempt("secret-name", () => calmarRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => calmarRatio({ name: "main", op: "status", password: "x" } as unknown as CalmarRatioSpec)));
    lines.push(attempt("unknown-field", () => calmarRatio({ name: "main", op: "status", retries: 3 } as unknown as CalmarRatioSpec)));
    lines.push(`clean ${describe(calmarRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(calmarRatio({ name: "main", op: "configure", drawdown: [0.18, 0.03, 0.25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CalmarRatioSpec, CalmarRatioResult>("calmarRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CalmarRatioSpec, CalmarRatioResult>("calmarRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-drawdown", () =>
      trap<CalmarRatioSpec, CalmarRatioResult>("calmarRatio", { name: "other", op: "configure", drawdown: [] })));
    lines.push(`clean ${describe(calmarRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(calmarRatio({ name: "main", op: "configure", drawdown: [0.18, 0.03, 0.25] })));
    const g = gate({ question: "finish calmar-ratio?" });
    const status = calmarRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
