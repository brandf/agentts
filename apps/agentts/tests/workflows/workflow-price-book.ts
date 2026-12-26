// price-book trap test workflow (sequence 2026-12-25ag slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  priceBook,
  type PriceBookResult,
  type PriceBookSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PriceBookInput { mode: string; label: string }
export interface PriceBookOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PriceBookResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PriceBookInput,
): PriceBookOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(priceBook({ name: "main", op: "configure", bookfigures: [90, 30, 12] })));
    lines.push(describe(priceBook({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(priceBook({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(priceBook({ name: "main", op: "configure", bookfigures: [90, 30, 12] })));
    lines.push(attempt("bad-op", () => priceBook({ name: "main", op: "peek" } as unknown as PriceBookSpec)));
    lines.push(attempt("reconfigure", () => priceBook({ name: "main", op: "configure", bookfigures: [90, 30, 12] })));
    lines.push(attempt("query-before-configure", () => priceBook({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bookfigures", () => priceBook({ name: "other", op: "configure", bookfigures: [] } as unknown as PriceBookSpec)));
    lines.push(attempt("bad-probe", () => priceBook({ name: "main", op: "query", probe: 0 } as unknown as PriceBookSpec)));
    lines.push(attempt("bookfigures-on-query", () => priceBook({ name: "main", op: "query", bookfigures: [90, 30, 12], probe: 1 } as unknown as PriceBookSpec)));
    lines.push(attempt("secret-name", () => priceBook({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => priceBook({ name: "main", op: "status", password: "x" } as unknown as PriceBookSpec)));
    lines.push(attempt("unknown-field", () => priceBook({ name: "main", op: "status", retries: 3 } as unknown as PriceBookSpec)));
    lines.push(`clean ${describe(priceBook({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(priceBook({ name: "main", op: "configure", bookfigures: [90, 30, 12] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PriceBookSpec, PriceBookResult>("priceBook", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PriceBookSpec, PriceBookResult>("priceBook", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bookfigures", () =>
      trap<PriceBookSpec, PriceBookResult>("priceBook", { name: "other", op: "configure", bookfigures: [] })));
    lines.push(`clean ${describe(priceBook({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(priceBook({ name: "main", op: "configure", bookfigures: [90, 30, 12] })));
    const g = gate({ question: "finish price-book?" });
    const status = priceBook({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
