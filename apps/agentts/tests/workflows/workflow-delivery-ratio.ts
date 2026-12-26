// delivery-ratio trap test workflow (sequence 2026-12-25ax slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deliveryRatio,
  type DeliveryRatioResult,
  type DeliveryRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeliveryRatioInput { mode: string; label: string }
export interface DeliveryRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeliveryRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeliveryRatioInput,
): DeliveryRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deliveryRatio({ name: "main", op: "configure", deliveryfigures: [940, 1000, 880] })));
    lines.push(describe(deliveryRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deliveryRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deliveryRatio({ name: "main", op: "configure", deliveryfigures: [940, 1000, 880] })));
    lines.push(attempt("bad-op", () => deliveryRatio({ name: "main", op: "peek" } as unknown as DeliveryRatioSpec)));
    lines.push(attempt("reconfigure", () => deliveryRatio({ name: "main", op: "configure", deliveryfigures: [940, 1000, 880] })));
    lines.push(attempt("query-before-configure", () => deliveryRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deliveryfigures", () => deliveryRatio({ name: "other", op: "configure", deliveryfigures: [] } as unknown as DeliveryRatioSpec)));
    lines.push(attempt("bad-probe", () => deliveryRatio({ name: "main", op: "query", probe: 0 } as unknown as DeliveryRatioSpec)));
    lines.push(attempt("deliveryfigures-on-query", () => deliveryRatio({ name: "main", op: "query", deliveryfigures: [940, 1000, 880], probe: 1 } as unknown as DeliveryRatioSpec)));
    lines.push(attempt("secret-name", () => deliveryRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deliveryRatio({ name: "main", op: "status", password: "x" } as unknown as DeliveryRatioSpec)));
    lines.push(attempt("unknown-field", () => deliveryRatio({ name: "main", op: "status", retries: 3 } as unknown as DeliveryRatioSpec)));
    lines.push(`clean ${describe(deliveryRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deliveryRatio({ name: "main", op: "configure", deliveryfigures: [940, 1000, 880] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeliveryRatioSpec, DeliveryRatioResult>("deliveryRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeliveryRatioSpec, DeliveryRatioResult>("deliveryRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deliveryfigures", () =>
      trap<DeliveryRatioSpec, DeliveryRatioResult>("deliveryRatio", { name: "other", op: "configure", deliveryfigures: [] })));
    lines.push(`clean ${describe(deliveryRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deliveryRatio({ name: "main", op: "configure", deliveryfigures: [940, 1000, 880] })));
    const g = gate({ question: "finish delivery-ratio?" });
    const status = deliveryRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
