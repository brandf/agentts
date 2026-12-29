// skewness-adjusted-var trap test workflow (sequence 2026-12-29i slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  skewnessAdjustedVar,
  type SkewnessAdjustedVarResult,
  type SkewnessAdjustedVarSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SkewnessAdjustedVarInput { mode: string; label: string }
export interface SkewnessAdjustedVarOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SkewnessAdjustedVarResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SkewnessAdjustedVarInput,
): SkewnessAdjustedVarOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(skewnessAdjustedVar({ name: "main", op: "configure", skewvarfigures: [0.75, 5] })));
    lines.push(describe(skewnessAdjustedVar({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(skewnessAdjustedVar({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(skewnessAdjustedVar({ name: "main", op: "configure", skewvarfigures: [0.75, 5] })));
    lines.push(attempt("bad-op", () => skewnessAdjustedVar({ name: "main", op: "peek" } as unknown as SkewnessAdjustedVarSpec)));
    lines.push(attempt("reconfigure", () => skewnessAdjustedVar({ name: "main", op: "configure", skewvarfigures: [0.75, 5] })));
    lines.push(attempt("query-before-configure", () => skewnessAdjustedVar({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-skewvarfigures", () => skewnessAdjustedVar({ name: "other", op: "configure", skewvarfigures: [] } as unknown as SkewnessAdjustedVarSpec)));
    lines.push(attempt("bad-probe", () => skewnessAdjustedVar({ name: "main", op: "query", probe: 0 } as unknown as SkewnessAdjustedVarSpec)));
    lines.push(attempt("skewvarfigures-on-query", () => skewnessAdjustedVar({ name: "main", op: "query", skewvarfigures: [0.75, 5], probe: 1 } as unknown as SkewnessAdjustedVarSpec)));
    lines.push(attempt("secret-name", () => skewnessAdjustedVar({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => skewnessAdjustedVar({ name: "main", op: "status", password: "x" } as unknown as SkewnessAdjustedVarSpec)));
    lines.push(attempt("unknown-field", () => skewnessAdjustedVar({ name: "main", op: "status", retries: 3 } as unknown as SkewnessAdjustedVarSpec)));
    lines.push(`clean ${describe(skewnessAdjustedVar({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(skewnessAdjustedVar({ name: "main", op: "configure", skewvarfigures: [0.75, 5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SkewnessAdjustedVarSpec, SkewnessAdjustedVarResult>("skewnessAdjustedVar", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SkewnessAdjustedVarSpec, SkewnessAdjustedVarResult>("skewnessAdjustedVar", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-skewvarfigures", () =>
      trap<SkewnessAdjustedVarSpec, SkewnessAdjustedVarResult>("skewnessAdjustedVar", { name: "other", op: "configure", skewvarfigures: [] })));
    lines.push(`clean ${describe(skewnessAdjustedVar({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(skewnessAdjustedVar({ name: "main", op: "configure", skewvarfigures: [0.75, 5] })));
    const g = gate({ question: "finish skewness-adjusted-var?" });
    const status = skewnessAdjustedVar({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
