// price-to-cash-flow trap test workflow (sequence 2026-12-25ai slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  priceToCashFlow,
  type PriceToCashFlowResult,
  type PriceToCashFlowSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PriceToCashFlowInput { mode: string; label: string }
export interface PriceToCashFlowOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PriceToCashFlowResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PriceToCashFlowInput,
): PriceToCashFlowOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(priceToCashFlow({ name: "main", op: "configure", pricecashfigures: [60, 10, 4] })));
    lines.push(describe(priceToCashFlow({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(priceToCashFlow({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(priceToCashFlow({ name: "main", op: "configure", pricecashfigures: [60, 10, 4] })));
    lines.push(attempt("bad-op", () => priceToCashFlow({ name: "main", op: "peek" } as unknown as PriceToCashFlowSpec)));
    lines.push(attempt("reconfigure", () => priceToCashFlow({ name: "main", op: "configure", pricecashfigures: [60, 10, 4] })));
    lines.push(attempt("query-before-configure", () => priceToCashFlow({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pricecashfigures", () => priceToCashFlow({ name: "other", op: "configure", pricecashfigures: [] } as unknown as PriceToCashFlowSpec)));
    lines.push(attempt("bad-probe", () => priceToCashFlow({ name: "main", op: "query", probe: 0 } as unknown as PriceToCashFlowSpec)));
    lines.push(attempt("pricecashfigures-on-query", () => priceToCashFlow({ name: "main", op: "query", pricecashfigures: [60, 10, 4], probe: 1 } as unknown as PriceToCashFlowSpec)));
    lines.push(attempt("secret-name", () => priceToCashFlow({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => priceToCashFlow({ name: "main", op: "status", password: "x" } as unknown as PriceToCashFlowSpec)));
    lines.push(attempt("unknown-field", () => priceToCashFlow({ name: "main", op: "status", retries: 3 } as unknown as PriceToCashFlowSpec)));
    lines.push(`clean ${describe(priceToCashFlow({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(priceToCashFlow({ name: "main", op: "configure", pricecashfigures: [60, 10, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PriceToCashFlowSpec, PriceToCashFlowResult>("priceToCashFlow", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PriceToCashFlowSpec, PriceToCashFlowResult>("priceToCashFlow", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pricecashfigures", () =>
      trap<PriceToCashFlowSpec, PriceToCashFlowResult>("priceToCashFlow", { name: "other", op: "configure", pricecashfigures: [] })));
    lines.push(`clean ${describe(priceToCashFlow({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(priceToCashFlow({ name: "main", op: "configure", pricecashfigures: [60, 10, 4] })));
    const g = gate({ question: "finish price-to-cash-flow?" });
    const status = priceToCashFlow({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
