// discountability-ratio trap test workflow (sequence 2026-12-25cg slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  discountabilityRatio,
  type DiscountabilityRatioResult,
  type DiscountabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiscountabilityRatioInput { mode: string; label: string }
export interface DiscountabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiscountabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiscountabilityRatioInput,
): DiscountabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(discountabilityRatio({ name: "main", op: "configure", discountabilityfigures: [870, 1000, 590] })));
    lines.push(describe(discountabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(discountabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(discountabilityRatio({ name: "main", op: "configure", discountabilityfigures: [870, 1000, 590] })));
    lines.push(attempt("bad-op", () => discountabilityRatio({ name: "main", op: "peek" } as unknown as DiscountabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => discountabilityRatio({ name: "main", op: "configure", discountabilityfigures: [870, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => discountabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-discountabilityfigures", () => discountabilityRatio({ name: "other", op: "configure", discountabilityfigures: [] } as unknown as DiscountabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => discountabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DiscountabilityRatioSpec)));
    lines.push(attempt("discountabilityfigures-on-query", () => discountabilityRatio({ name: "main", op: "query", discountabilityfigures: [870, 1000, 590], probe: 1 } as unknown as DiscountabilityRatioSpec)));
    lines.push(attempt("secret-name", () => discountabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => discountabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DiscountabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => discountabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DiscountabilityRatioSpec)));
    lines.push(`clean ${describe(discountabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(discountabilityRatio({ name: "main", op: "configure", discountabilityfigures: [870, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiscountabilityRatioSpec, DiscountabilityRatioResult>("discountabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiscountabilityRatioSpec, DiscountabilityRatioResult>("discountabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-discountabilityfigures", () =>
      trap<DiscountabilityRatioSpec, DiscountabilityRatioResult>("discountabilityRatio", { name: "other", op: "configure", discountabilityfigures: [] })));
    lines.push(`clean ${describe(discountabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(discountabilityRatio({ name: "main", op: "configure", discountabilityfigures: [870, 1000, 590] })));
    const g = gate({ question: "finish discountability-ratio?" });
    const status = discountabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
