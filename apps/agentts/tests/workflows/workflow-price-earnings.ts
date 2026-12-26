// price-earnings trap test workflow (sequence 2026-12-25af slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  priceEarnings,
  type PriceEarningsResult,
  type PriceEarningsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PriceEarningsInput { mode: string; label: string }
export interface PriceEarningsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PriceEarningsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PriceEarningsInput,
): PriceEarningsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(priceEarnings({ name: "main", op: "configure", marketfigures: [120, 8, 6] })));
    lines.push(describe(priceEarnings({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(priceEarnings({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(priceEarnings({ name: "main", op: "configure", marketfigures: [120, 8, 6] })));
    lines.push(attempt("bad-op", () => priceEarnings({ name: "main", op: "peek" } as unknown as PriceEarningsSpec)));
    lines.push(attempt("reconfigure", () => priceEarnings({ name: "main", op: "configure", marketfigures: [120, 8, 6] })));
    lines.push(attempt("query-before-configure", () => priceEarnings({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-marketfigures", () => priceEarnings({ name: "other", op: "configure", marketfigures: [] } as unknown as PriceEarningsSpec)));
    lines.push(attempt("bad-probe", () => priceEarnings({ name: "main", op: "query", probe: 0 } as unknown as PriceEarningsSpec)));
    lines.push(attempt("marketfigures-on-query", () => priceEarnings({ name: "main", op: "query", marketfigures: [120, 8, 6], probe: 1 } as unknown as PriceEarningsSpec)));
    lines.push(attempt("secret-name", () => priceEarnings({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => priceEarnings({ name: "main", op: "status", password: "x" } as unknown as PriceEarningsSpec)));
    lines.push(attempt("unknown-field", () => priceEarnings({ name: "main", op: "status", retries: 3 } as unknown as PriceEarningsSpec)));
    lines.push(`clean ${describe(priceEarnings({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(priceEarnings({ name: "main", op: "configure", marketfigures: [120, 8, 6] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PriceEarningsSpec, PriceEarningsResult>("priceEarnings", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PriceEarningsSpec, PriceEarningsResult>("priceEarnings", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-marketfigures", () =>
      trap<PriceEarningsSpec, PriceEarningsResult>("priceEarnings", { name: "other", op: "configure", marketfigures: [] })));
    lines.push(`clean ${describe(priceEarnings({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(priceEarnings({ name: "main", op: "configure", marketfigures: [120, 8, 6] })));
    const g = gate({ question: "finish price-earnings?" });
    const status = priceEarnings({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
