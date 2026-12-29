// conditional-drawdown-at-risk trap test workflow (sequence 2026-12-29g slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  conditionalDrawdownAtRisk,
  type ConditionalDrawdownAtRiskResult,
  type ConditionalDrawdownAtRiskSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConditionalDrawdownAtRiskInput { mode: string; label: string }
export interface ConditionalDrawdownAtRiskOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConditionalDrawdownAtRiskResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConditionalDrawdownAtRiskInput,
): ConditionalDrawdownAtRiskOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(conditionalDrawdownAtRisk({ name: "main", op: "configure", cdarfigures: [0.45, 3] })));
    lines.push(describe(conditionalDrawdownAtRisk({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(conditionalDrawdownAtRisk({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(conditionalDrawdownAtRisk({ name: "main", op: "configure", cdarfigures: [0.45, 3] })));
    lines.push(attempt("bad-op", () => conditionalDrawdownAtRisk({ name: "main", op: "peek" } as unknown as ConditionalDrawdownAtRiskSpec)));
    lines.push(attempt("reconfigure", () => conditionalDrawdownAtRisk({ name: "main", op: "configure", cdarfigures: [0.45, 3] })));
    lines.push(attempt("query-before-configure", () => conditionalDrawdownAtRisk({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cdarfigures", () => conditionalDrawdownAtRisk({ name: "other", op: "configure", cdarfigures: [] } as unknown as ConditionalDrawdownAtRiskSpec)));
    lines.push(attempt("bad-probe", () => conditionalDrawdownAtRisk({ name: "main", op: "query", probe: 0 } as unknown as ConditionalDrawdownAtRiskSpec)));
    lines.push(attempt("cdarfigures-on-query", () => conditionalDrawdownAtRisk({ name: "main", op: "query", cdarfigures: [0.45, 3], probe: 1 } as unknown as ConditionalDrawdownAtRiskSpec)));
    lines.push(attempt("secret-name", () => conditionalDrawdownAtRisk({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => conditionalDrawdownAtRisk({ name: "main", op: "status", password: "x" } as unknown as ConditionalDrawdownAtRiskSpec)));
    lines.push(attempt("unknown-field", () => conditionalDrawdownAtRisk({ name: "main", op: "status", retries: 3 } as unknown as ConditionalDrawdownAtRiskSpec)));
    lines.push(`clean ${describe(conditionalDrawdownAtRisk({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(conditionalDrawdownAtRisk({ name: "main", op: "configure", cdarfigures: [0.45, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConditionalDrawdownAtRiskSpec, ConditionalDrawdownAtRiskResult>("conditionalDrawdownAtRisk", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConditionalDrawdownAtRiskSpec, ConditionalDrawdownAtRiskResult>("conditionalDrawdownAtRisk", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cdarfigures", () =>
      trap<ConditionalDrawdownAtRiskSpec, ConditionalDrawdownAtRiskResult>("conditionalDrawdownAtRisk", { name: "other", op: "configure", cdarfigures: [] })));
    lines.push(`clean ${describe(conditionalDrawdownAtRisk({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(conditionalDrawdownAtRisk({ name: "main", op: "configure", cdarfigures: [0.45, 3] })));
    const g = gate({ question: "finish conditional-drawdown-at-risk?" });
    const status = conditionalDrawdownAtRisk({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
