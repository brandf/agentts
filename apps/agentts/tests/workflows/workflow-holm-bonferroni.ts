// holm-bonferroni trap test workflow (PM 2026-12-25c slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  holmBonferroni,
  type HolmBonferroniResult,
  type HolmBonferroniSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HolmBonferroniInput { mode: string; label: string }
export interface HolmBonferroniOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HolmBonferroniResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HolmBonferroniInput,
): HolmBonferroniOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(holmBonferroni({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(describe(holmBonferroni({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(holmBonferroni({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(holmBonferroni({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => holmBonferroni({ name: "main", op: "peek" } as unknown as HolmBonferroniSpec)));
    lines.push(attempt("reconfigure", () => holmBonferroni({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => holmBonferroni({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pvalues", () => holmBonferroni({ name: "other", op: "configure", pvalues: [0.01], alpha: 0.05 } as unknown as HolmBonferroniSpec)));
    lines.push(attempt("bad-alpha", () => holmBonferroni({ name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 } as unknown as HolmBonferroniSpec)));
    lines.push(attempt("bad-probe", () => holmBonferroni({ name: "main", op: "query", probe: 0 } as unknown as HolmBonferroniSpec)));
    lines.push(attempt("pvalues-on-query", () => holmBonferroni({ name: "main", op: "query", pvalues: [0.01, 0.04, 0.03, 0.005], probe: 1 } as unknown as HolmBonferroniSpec)));
    lines.push(attempt("secret-name", () => holmBonferroni({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => holmBonferroni({ name: "main", op: "status", password: "x" } as unknown as HolmBonferroniSpec)));
    lines.push(attempt("unknown-field", () => holmBonferroni({ name: "main", op: "status", retries: 3 } as unknown as HolmBonferroniSpec)));
    lines.push(`clean ${describe(holmBonferroni({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(holmBonferroni({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<HolmBonferroniSpec, HolmBonferroniResult>("holmBonferroni", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HolmBonferroniSpec, HolmBonferroniResult>("holmBonferroni", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<HolmBonferroniSpec, HolmBonferroniResult>("holmBonferroni", { name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 })));
    lines.push(`clean ${describe(holmBonferroni({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(holmBonferroni({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    const g = gate({ question: "finish holm-bonferroni?" });
    const status = holmBonferroni({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
