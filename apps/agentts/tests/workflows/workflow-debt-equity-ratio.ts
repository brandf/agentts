// debt-equity-ratio trap test workflow (sequence 2026-12-25ad slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  debtEquityRatio,
  type DebtEquityRatioResult,
  type DebtEquityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebtEquityRatioInput { mode: string; label: string }
export interface DebtEquityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebtEquityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DebtEquityRatioInput,
): DebtEquityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(debtEquityRatio({ name: "main", op: "configure", capitalstructure: [150, 100, 50] })));
    lines.push(describe(debtEquityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(debtEquityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(debtEquityRatio({ name: "main", op: "configure", capitalstructure: [150, 100, 50] })));
    lines.push(attempt("bad-op", () => debtEquityRatio({ name: "main", op: "peek" } as unknown as DebtEquityRatioSpec)));
    lines.push(attempt("reconfigure", () => debtEquityRatio({ name: "main", op: "configure", capitalstructure: [150, 100, 50] })));
    lines.push(attempt("query-before-configure", () => debtEquityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-capitalstructure", () => debtEquityRatio({ name: "other", op: "configure", capitalstructure: [] } as unknown as DebtEquityRatioSpec)));
    lines.push(attempt("bad-probe", () => debtEquityRatio({ name: "main", op: "query", probe: 0 } as unknown as DebtEquityRatioSpec)));
    lines.push(attempt("capitalstructure-on-query", () => debtEquityRatio({ name: "main", op: "query", capitalstructure: [150, 100, 50], probe: 1 } as unknown as DebtEquityRatioSpec)));
    lines.push(attempt("secret-name", () => debtEquityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debtEquityRatio({ name: "main", op: "status", password: "x" } as unknown as DebtEquityRatioSpec)));
    lines.push(attempt("unknown-field", () => debtEquityRatio({ name: "main", op: "status", retries: 3 } as unknown as DebtEquityRatioSpec)));
    lines.push(`clean ${describe(debtEquityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(debtEquityRatio({ name: "main", op: "configure", capitalstructure: [150, 100, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DebtEquityRatioSpec, DebtEquityRatioResult>("debtEquityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebtEquityRatioSpec, DebtEquityRatioResult>("debtEquityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-capitalstructure", () =>
      trap<DebtEquityRatioSpec, DebtEquityRatioResult>("debtEquityRatio", { name: "other", op: "configure", capitalstructure: [] })));
    lines.push(`clean ${describe(debtEquityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(debtEquityRatio({ name: "main", op: "configure", capitalstructure: [150, 100, 50] })));
    const g = gate({ question: "finish debt-equity-ratio?" });
    const status = debtEquityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
