// orderability-ratio trap test workflow (sequence 2026-12-25bt slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  orderabilityRatio,
  type OrderabilityRatioResult,
  type OrderabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OrderabilityRatioInput { mode: string; label: string }
export interface OrderabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OrderabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: OrderabilityRatioInput,
): OrderabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(orderabilityRatio({ name: "main", op: "configure", orderabilityfigures: [690, 1000, 380] })));
    lines.push(describe(orderabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(orderabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(orderabilityRatio({ name: "main", op: "configure", orderabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("bad-op", () => orderabilityRatio({ name: "main", op: "peek" } as unknown as OrderabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => orderabilityRatio({ name: "main", op: "configure", orderabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => orderabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-orderabilityfigures", () => orderabilityRatio({ name: "other", op: "configure", orderabilityfigures: [] } as unknown as OrderabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => orderabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as OrderabilityRatioSpec)));
    lines.push(attempt("orderabilityfigures-on-query", () => orderabilityRatio({ name: "main", op: "query", orderabilityfigures: [690, 1000, 380], probe: 1 } as unknown as OrderabilityRatioSpec)));
    lines.push(attempt("secret-name", () => orderabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => orderabilityRatio({ name: "main", op: "status", password: "x" } as unknown as OrderabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => orderabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as OrderabilityRatioSpec)));
    lines.push(`clean ${describe(orderabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(orderabilityRatio({ name: "main", op: "configure", orderabilityfigures: [690, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<OrderabilityRatioSpec, OrderabilityRatioResult>("orderabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OrderabilityRatioSpec, OrderabilityRatioResult>("orderabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-orderabilityfigures", () =>
      trap<OrderabilityRatioSpec, OrderabilityRatioResult>("orderabilityRatio", { name: "other", op: "configure", orderabilityfigures: [] })));
    lines.push(`clean ${describe(orderabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(orderabilityRatio({ name: "main", op: "configure", orderabilityfigures: [690, 1000, 380] })));
    const g = gate({ question: "finish orderability-ratio?" });
    const status = orderabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
