// inventoryability-ratio trap test workflow (sequence 2026-12-25cx slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  inventoryabilityRatio,
  type InventoryabilityRatioResult,
  type InventoryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InventoryabilityRatioInput { mode: string; label: string }
export interface InventoryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InventoryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InventoryabilityRatioInput,
): InventoryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(inventoryabilityRatio({ name: "main", op: "configure", inventoryabilityfigures: [880, 1000, 590] })));
    lines.push(describe(inventoryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(inventoryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(inventoryabilityRatio({ name: "main", op: "configure", inventoryabilityfigures: [880, 1000, 590] })));
    lines.push(attempt("bad-op", () => inventoryabilityRatio({ name: "main", op: "peek" } as unknown as InventoryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => inventoryabilityRatio({ name: "main", op: "configure", inventoryabilityfigures: [880, 1000, 590] })));
    lines.push(attempt("query-before-configure", () => inventoryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inventoryabilityfigures", () => inventoryabilityRatio({ name: "other", op: "configure", inventoryabilityfigures: [] } as unknown as InventoryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => inventoryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InventoryabilityRatioSpec)));
    lines.push(attempt("inventoryabilityfigures-on-query", () => inventoryabilityRatio({ name: "main", op: "query", inventoryabilityfigures: [880, 1000, 590], probe: 1 } as unknown as InventoryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => inventoryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => inventoryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InventoryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => inventoryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InventoryabilityRatioSpec)));
    lines.push(`clean ${describe(inventoryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(inventoryabilityRatio({ name: "main", op: "configure", inventoryabilityfigures: [880, 1000, 590] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InventoryabilityRatioSpec, InventoryabilityRatioResult>("inventoryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InventoryabilityRatioSpec, InventoryabilityRatioResult>("inventoryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-inventoryabilityfigures", () =>
      trap<InventoryabilityRatioSpec, InventoryabilityRatioResult>("inventoryabilityRatio", { name: "other", op: "configure", inventoryabilityfigures: [] })));
    lines.push(`clean ${describe(inventoryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(inventoryabilityRatio({ name: "main", op: "configure", inventoryabilityfigures: [880, 1000, 590] })));
    const g = gate({ question: "finish inventoryability-ratio?" });
    const status = inventoryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
