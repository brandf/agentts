// deflated-sharpe-ratio trap test workflow (sequence 2026-12-29b slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deflatedSharpeRatio,
  type DeflatedSharpeRatioResult,
  type DeflatedSharpeRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeflatedSharpeRatioInput { mode: string; label: string }
export interface DeflatedSharpeRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeflatedSharpeRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeflatedSharpeRatioInput,
): DeflatedSharpeRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deflatedSharpeRatio({ name: "main", op: "configure", dsrfigures: [2, 1, 17, 0.5, 5, 50] })));
    lines.push(describe(deflatedSharpeRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deflatedSharpeRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deflatedSharpeRatio({ name: "main", op: "configure", dsrfigures: [2, 1, 17, 0.5, 5, 50] })));
    lines.push(attempt("bad-op", () => deflatedSharpeRatio({ name: "main", op: "peek" } as unknown as DeflatedSharpeRatioSpec)));
    lines.push(attempt("reconfigure", () => deflatedSharpeRatio({ name: "main", op: "configure", dsrfigures: [2, 1, 17, 0.5, 5, 50] })));
    lines.push(attempt("query-before-configure", () => deflatedSharpeRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-dsrfigures", () => deflatedSharpeRatio({ name: "other", op: "configure", dsrfigures: [] } as unknown as DeflatedSharpeRatioSpec)));
    lines.push(attempt("bad-probe", () => deflatedSharpeRatio({ name: "main", op: "query", probe: 0 } as unknown as DeflatedSharpeRatioSpec)));
    lines.push(attempt("dsrfigures-on-query", () => deflatedSharpeRatio({ name: "main", op: "query", dsrfigures: [2, 1, 17, 0.5, 5, 50], probe: 1 } as unknown as DeflatedSharpeRatioSpec)));
    lines.push(attempt("secret-name", () => deflatedSharpeRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deflatedSharpeRatio({ name: "main", op: "status", password: "x" } as unknown as DeflatedSharpeRatioSpec)));
    lines.push(attempt("unknown-field", () => deflatedSharpeRatio({ name: "main", op: "status", retries: 3 } as unknown as DeflatedSharpeRatioSpec)));
    lines.push(`clean ${describe(deflatedSharpeRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deflatedSharpeRatio({ name: "main", op: "configure", dsrfigures: [2, 1, 17, 0.5, 5, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeflatedSharpeRatioSpec, DeflatedSharpeRatioResult>("deflatedSharpeRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeflatedSharpeRatioSpec, DeflatedSharpeRatioResult>("deflatedSharpeRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dsrfigures", () =>
      trap<DeflatedSharpeRatioSpec, DeflatedSharpeRatioResult>("deflatedSharpeRatio", { name: "other", op: "configure", dsrfigures: [] })));
    lines.push(`clean ${describe(deflatedSharpeRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deflatedSharpeRatio({ name: "main", op: "configure", dsrfigures: [2, 1, 17, 0.5, 5, 50] })));
    const g = gate({ question: "finish deflated-sharpe-ratio?" });
    const status = deflatedSharpeRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
