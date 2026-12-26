// diversification-ratio trap test workflow (sequence 2026-12-25ac slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  diversificationRatio,
  type DiversificationRatioResult,
  type DiversificationRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiversificationRatioInput { mode: string; label: string }
export interface DiversificationRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiversificationRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiversificationRatioInput,
): DiversificationRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(diversificationRatio({ name: "main", op: "configure", volatilities: [0.24, 0.16, 0.03] })));
    lines.push(describe(diversificationRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(diversificationRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diversificationRatio({ name: "main", op: "configure", volatilities: [0.24, 0.16, 0.03] })));
    lines.push(attempt("bad-op", () => diversificationRatio({ name: "main", op: "peek" } as unknown as DiversificationRatioSpec)));
    lines.push(attempt("reconfigure", () => diversificationRatio({ name: "main", op: "configure", volatilities: [0.24, 0.16, 0.03] })));
    lines.push(attempt("query-before-configure", () => diversificationRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-volatilities", () => diversificationRatio({ name: "other", op: "configure", volatilities: [] } as unknown as DiversificationRatioSpec)));
    lines.push(attempt("bad-probe", () => diversificationRatio({ name: "main", op: "query", probe: 0 } as unknown as DiversificationRatioSpec)));
    lines.push(attempt("volatilities-on-query", () => diversificationRatio({ name: "main", op: "query", volatilities: [0.24, 0.16, 0.03], probe: 1 } as unknown as DiversificationRatioSpec)));
    lines.push(attempt("secret-name", () => diversificationRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => diversificationRatio({ name: "main", op: "status", password: "x" } as unknown as DiversificationRatioSpec)));
    lines.push(attempt("unknown-field", () => diversificationRatio({ name: "main", op: "status", retries: 3 } as unknown as DiversificationRatioSpec)));
    lines.push(`clean ${describe(diversificationRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diversificationRatio({ name: "main", op: "configure", volatilities: [0.24, 0.16, 0.03] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiversificationRatioSpec, DiversificationRatioResult>("diversificationRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiversificationRatioSpec, DiversificationRatioResult>("diversificationRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-volatilities", () =>
      trap<DiversificationRatioSpec, DiversificationRatioResult>("diversificationRatio", { name: "other", op: "configure", volatilities: [] })));
    lines.push(`clean ${describe(diversificationRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diversificationRatio({ name: "main", op: "configure", volatilities: [0.24, 0.16, 0.03] })));
    const g = gate({ question: "finish diversification-ratio?" });
    const status = diversificationRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
