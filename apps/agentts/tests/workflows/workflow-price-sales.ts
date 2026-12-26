// price-sales trap test workflow (sequence 2026-12-25ag slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  priceSales,
  type PriceSalesResult,
  type PriceSalesSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PriceSalesInput { mode: string; label: string }
export interface PriceSalesOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PriceSalesResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PriceSalesInput,
): PriceSalesOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(priceSales({ name: "main", op: "configure", salesfigures: [75, 25, 15] })));
    lines.push(describe(priceSales({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(priceSales({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(priceSales({ name: "main", op: "configure", salesfigures: [75, 25, 15] })));
    lines.push(attempt("bad-op", () => priceSales({ name: "main", op: "peek" } as unknown as PriceSalesSpec)));
    lines.push(attempt("reconfigure", () => priceSales({ name: "main", op: "configure", salesfigures: [75, 25, 15] })));
    lines.push(attempt("query-before-configure", () => priceSales({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-salesfigures", () => priceSales({ name: "other", op: "configure", salesfigures: [] } as unknown as PriceSalesSpec)));
    lines.push(attempt("bad-probe", () => priceSales({ name: "main", op: "query", probe: 0 } as unknown as PriceSalesSpec)));
    lines.push(attempt("salesfigures-on-query", () => priceSales({ name: "main", op: "query", salesfigures: [75, 25, 15], probe: 1 } as unknown as PriceSalesSpec)));
    lines.push(attempt("secret-name", () => priceSales({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => priceSales({ name: "main", op: "status", password: "x" } as unknown as PriceSalesSpec)));
    lines.push(attempt("unknown-field", () => priceSales({ name: "main", op: "status", retries: 3 } as unknown as PriceSalesSpec)));
    lines.push(`clean ${describe(priceSales({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(priceSales({ name: "main", op: "configure", salesfigures: [75, 25, 15] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PriceSalesSpec, PriceSalesResult>("priceSales", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PriceSalesSpec, PriceSalesResult>("priceSales", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-salesfigures", () =>
      trap<PriceSalesSpec, PriceSalesResult>("priceSales", { name: "other", op: "configure", salesfigures: [] })));
    lines.push(`clean ${describe(priceSales({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(priceSales({ name: "main", op: "configure", salesfigures: [75, 25, 15] })));
    const g = gate({ question: "finish price-sales?" });
    const status = priceSales({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
