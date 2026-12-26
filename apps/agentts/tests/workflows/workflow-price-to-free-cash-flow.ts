// price-to-free-cash-flow trap test workflow (sequence 2026-12-25ak slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  priceToFreeCashFlow,
  type PriceToFreeCashFlowResult,
  type PriceToFreeCashFlowSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PriceToFreeCashFlowInput { mode: string; label: string }
export interface PriceToFreeCashFlowOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PriceToFreeCashFlowResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PriceToFreeCashFlowInput,
): PriceToFreeCashFlowOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(priceToFreeCashFlow({ name: "main", op: "configure", pricefcffigures: [900, 100, 50] })));
    lines.push(describe(priceToFreeCashFlow({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(priceToFreeCashFlow({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(priceToFreeCashFlow({ name: "main", op: "configure", pricefcffigures: [900, 100, 50] })));
    lines.push(attempt("bad-op", () => priceToFreeCashFlow({ name: "main", op: "peek" } as unknown as PriceToFreeCashFlowSpec)));
    lines.push(attempt("reconfigure", () => priceToFreeCashFlow({ name: "main", op: "configure", pricefcffigures: [900, 100, 50] })));
    lines.push(attempt("query-before-configure", () => priceToFreeCashFlow({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pricefcffigures", () => priceToFreeCashFlow({ name: "other", op: "configure", pricefcffigures: [] } as unknown as PriceToFreeCashFlowSpec)));
    lines.push(attempt("bad-probe", () => priceToFreeCashFlow({ name: "main", op: "query", probe: 0 } as unknown as PriceToFreeCashFlowSpec)));
    lines.push(attempt("pricefcffigures-on-query", () => priceToFreeCashFlow({ name: "main", op: "query", pricefcffigures: [900, 100, 50], probe: 1 } as unknown as PriceToFreeCashFlowSpec)));
    lines.push(attempt("secret-name", () => priceToFreeCashFlow({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => priceToFreeCashFlow({ name: "main", op: "status", password: "x" } as unknown as PriceToFreeCashFlowSpec)));
    lines.push(attempt("unknown-field", () => priceToFreeCashFlow({ name: "main", op: "status", retries: 3 } as unknown as PriceToFreeCashFlowSpec)));
    lines.push(`clean ${describe(priceToFreeCashFlow({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(priceToFreeCashFlow({ name: "main", op: "configure", pricefcffigures: [900, 100, 50] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PriceToFreeCashFlowSpec, PriceToFreeCashFlowResult>("priceToFreeCashFlow", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PriceToFreeCashFlowSpec, PriceToFreeCashFlowResult>("priceToFreeCashFlow", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pricefcffigures", () =>
      trap<PriceToFreeCashFlowSpec, PriceToFreeCashFlowResult>("priceToFreeCashFlow", { name: "other", op: "configure", pricefcffigures: [] })));
    lines.push(`clean ${describe(priceToFreeCashFlow({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(priceToFreeCashFlow({ name: "main", op: "configure", pricefcffigures: [900, 100, 50] })));
    const g = gate({ question: "finish price-to-free-cash-flow?" });
    const status = priceToFreeCashFlow({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
