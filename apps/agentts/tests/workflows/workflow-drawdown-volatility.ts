// drawdown-volatility trap test workflow (sequence 2026-12-29h slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  drawdownVolatility,
  type DrawdownVolatilityResult,
  type DrawdownVolatilitySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DrawdownVolatilityInput { mode: string; label: string }
export interface DrawdownVolatilityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DrawdownVolatilityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DrawdownVolatilityInput,
): DrawdownVolatilityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(drawdownVolatility({ name: "main", op: "configure", ddvolfigures: [0.36, 3] })));
    lines.push(describe(drawdownVolatility({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(drawdownVolatility({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(drawdownVolatility({ name: "main", op: "configure", ddvolfigures: [0.36, 3] })));
    lines.push(attempt("bad-op", () => drawdownVolatility({ name: "main", op: "peek" } as unknown as DrawdownVolatilitySpec)));
    lines.push(attempt("reconfigure", () => drawdownVolatility({ name: "main", op: "configure", ddvolfigures: [0.36, 3] })));
    lines.push(attempt("query-before-configure", () => drawdownVolatility({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ddvolfigures", () => drawdownVolatility({ name: "other", op: "configure", ddvolfigures: [] } as unknown as DrawdownVolatilitySpec)));
    lines.push(attempt("bad-probe", () => drawdownVolatility({ name: "main", op: "query", probe: 0 } as unknown as DrawdownVolatilitySpec)));
    lines.push(attempt("ddvolfigures-on-query", () => drawdownVolatility({ name: "main", op: "query", ddvolfigures: [0.36, 3], probe: 1 } as unknown as DrawdownVolatilitySpec)));
    lines.push(attempt("secret-name", () => drawdownVolatility({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => drawdownVolatility({ name: "main", op: "status", password: "x" } as unknown as DrawdownVolatilitySpec)));
    lines.push(attempt("unknown-field", () => drawdownVolatility({ name: "main", op: "status", retries: 3 } as unknown as DrawdownVolatilitySpec)));
    lines.push(`clean ${describe(drawdownVolatility({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(drawdownVolatility({ name: "main", op: "configure", ddvolfigures: [0.36, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DrawdownVolatilitySpec, DrawdownVolatilityResult>("drawdownVolatility", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DrawdownVolatilitySpec, DrawdownVolatilityResult>("drawdownVolatility", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ddvolfigures", () =>
      trap<DrawdownVolatilitySpec, DrawdownVolatilityResult>("drawdownVolatility", { name: "other", op: "configure", ddvolfigures: [] })));
    lines.push(`clean ${describe(drawdownVolatility({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(drawdownVolatility({ name: "main", op: "configure", ddvolfigures: [0.36, 3] })));
    const g = gate({ question: "finish drawdown-volatility?" });
    const status = drawdownVolatility({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
