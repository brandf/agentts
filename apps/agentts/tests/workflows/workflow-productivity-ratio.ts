// productivity-ratio trap test workflow (sequence 2026-12-25ax slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  productivityRatio,
  type ProductivityRatioResult,
  type ProductivityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ProductivityRatioInput { mode: string; label: string }
export interface ProductivityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ProductivityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ProductivityRatioInput,
): ProductivityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(productivityRatio({ name: "main", op: "configure", productivityfigures: [860, 1000, 730] })));
    lines.push(describe(productivityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(productivityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(productivityRatio({ name: "main", op: "configure", productivityfigures: [860, 1000, 730] })));
    lines.push(attempt("bad-op", () => productivityRatio({ name: "main", op: "peek" } as unknown as ProductivityRatioSpec)));
    lines.push(attempt("reconfigure", () => productivityRatio({ name: "main", op: "configure", productivityfigures: [860, 1000, 730] })));
    lines.push(attempt("query-before-configure", () => productivityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-productivityfigures", () => productivityRatio({ name: "other", op: "configure", productivityfigures: [] } as unknown as ProductivityRatioSpec)));
    lines.push(attempt("bad-probe", () => productivityRatio({ name: "main", op: "query", probe: 0 } as unknown as ProductivityRatioSpec)));
    lines.push(attempt("productivityfigures-on-query", () => productivityRatio({ name: "main", op: "query", productivityfigures: [860, 1000, 730], probe: 1 } as unknown as ProductivityRatioSpec)));
    lines.push(attempt("secret-name", () => productivityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => productivityRatio({ name: "main", op: "status", password: "x" } as unknown as ProductivityRatioSpec)));
    lines.push(attempt("unknown-field", () => productivityRatio({ name: "main", op: "status", retries: 3 } as unknown as ProductivityRatioSpec)));
    lines.push(`clean ${describe(productivityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(productivityRatio({ name: "main", op: "configure", productivityfigures: [860, 1000, 730] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ProductivityRatioSpec, ProductivityRatioResult>("productivityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ProductivityRatioSpec, ProductivityRatioResult>("productivityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-productivityfigures", () =>
      trap<ProductivityRatioSpec, ProductivityRatioResult>("productivityRatio", { name: "other", op: "configure", productivityfigures: [] })));
    lines.push(`clean ${describe(productivityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(productivityRatio({ name: "main", op: "configure", productivityfigures: [860, 1000, 730] })));
    const g = gate({ question: "finish productivity-ratio?" });
    const status = productivityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
