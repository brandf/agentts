// shippability-ratio trap test workflow (sequence 2026-12-25cz slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shippabilityRatio,
  type ShippabilityRatioResult,
  type ShippabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShippabilityRatioInput { mode: string; label: string }
export interface ShippabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShippabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShippabilityRatioInput,
): ShippabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shippabilityRatio({ name: "main", op: "configure", shippabilityfigures: [740, 1000, 370] })));
    lines.push(describe(shippabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(shippabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shippabilityRatio({ name: "main", op: "configure", shippabilityfigures: [740, 1000, 370] })));
    lines.push(attempt("bad-op", () => shippabilityRatio({ name: "main", op: "peek" } as unknown as ShippabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => shippabilityRatio({ name: "main", op: "configure", shippabilityfigures: [740, 1000, 370] })));
    lines.push(attempt("query-before-configure", () => shippabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-shippabilityfigures", () => shippabilityRatio({ name: "other", op: "configure", shippabilityfigures: [] } as unknown as ShippabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => shippabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ShippabilityRatioSpec)));
    lines.push(attempt("shippabilityfigures-on-query", () => shippabilityRatio({ name: "main", op: "query", shippabilityfigures: [740, 1000, 370], probe: 1 } as unknown as ShippabilityRatioSpec)));
    lines.push(attempt("secret-name", () => shippabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shippabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ShippabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => shippabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ShippabilityRatioSpec)));
    lines.push(`clean ${describe(shippabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shippabilityRatio({ name: "main", op: "configure", shippabilityfigures: [740, 1000, 370] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShippabilityRatioSpec, ShippabilityRatioResult>("shippabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShippabilityRatioSpec, ShippabilityRatioResult>("shippabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-shippabilityfigures", () =>
      trap<ShippabilityRatioSpec, ShippabilityRatioResult>("shippabilityRatio", { name: "other", op: "configure", shippabilityfigures: [] })));
    lines.push(`clean ${describe(shippabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shippabilityRatio({ name: "main", op: "configure", shippabilityfigures: [740, 1000, 370] })));
    const g = gate({ question: "finish shippability-ratio?" });
    const status = shippabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
