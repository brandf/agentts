// capital-asset-pricing-model trap test workflow (sequence 2026-12-25z slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  capitalAssetPricingModel,
  type CapitalAssetPricingModelResult,
  type CapitalAssetPricingModelSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CapitalAssetPricingModelInput { mode: string; label: string }
export interface CapitalAssetPricingModelOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CapitalAssetPricingModelResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CapitalAssetPricingModelInput,
): CapitalAssetPricingModelOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(capitalAssetPricingModel({ name: "main", op: "configure", asset: [0.03, 1.2, 0.11] })));
    lines.push(describe(capitalAssetPricingModel({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(capitalAssetPricingModel({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(capitalAssetPricingModel({ name: "main", op: "configure", asset: [0.03, 1.2, 0.11] })));
    lines.push(attempt("bad-op", () => capitalAssetPricingModel({ name: "main", op: "peek" } as unknown as CapitalAssetPricingModelSpec)));
    lines.push(attempt("reconfigure", () => capitalAssetPricingModel({ name: "main", op: "configure", asset: [0.03, 1.2, 0.11] })));
    lines.push(attempt("query-before-configure", () => capitalAssetPricingModel({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-asset", () => capitalAssetPricingModel({ name: "other", op: "configure", asset: [] } as unknown as CapitalAssetPricingModelSpec)));
    lines.push(attempt("bad-probe", () => capitalAssetPricingModel({ name: "main", op: "query", probe: 0 } as unknown as CapitalAssetPricingModelSpec)));
    lines.push(attempt("asset-on-query", () => capitalAssetPricingModel({ name: "main", op: "query", asset: [0.03, 1.2, 0.11], probe: 1 } as unknown as CapitalAssetPricingModelSpec)));
    lines.push(attempt("secret-name", () => capitalAssetPricingModel({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => capitalAssetPricingModel({ name: "main", op: "status", password: "x" } as unknown as CapitalAssetPricingModelSpec)));
    lines.push(attempt("unknown-field", () => capitalAssetPricingModel({ name: "main", op: "status", retries: 3 } as unknown as CapitalAssetPricingModelSpec)));
    lines.push(`clean ${describe(capitalAssetPricingModel({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(capitalAssetPricingModel({ name: "main", op: "configure", asset: [0.03, 1.2, 0.11] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CapitalAssetPricingModelSpec, CapitalAssetPricingModelResult>("capitalAssetPricingModel", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CapitalAssetPricingModelSpec, CapitalAssetPricingModelResult>("capitalAssetPricingModel", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-asset", () =>
      trap<CapitalAssetPricingModelSpec, CapitalAssetPricingModelResult>("capitalAssetPricingModel", { name: "other", op: "configure", asset: [] })));
    lines.push(`clean ${describe(capitalAssetPricingModel({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(capitalAssetPricingModel({ name: "main", op: "configure", asset: [0.03, 1.2, 0.11] })));
    const g = gate({ question: "finish capital-asset-pricing-model?" });
    const status = capitalAssetPricingModel({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
