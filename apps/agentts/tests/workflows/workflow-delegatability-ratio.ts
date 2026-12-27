// delegatability-ratio trap test workflow (sequence 2026-12-25cb slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  delegatabilityRatio,
  type DelegatabilityRatioResult,
  type DelegatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DelegatabilityRatioInput { mode: string; label: string }
export interface DelegatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DelegatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DelegatabilityRatioInput,
): DelegatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(delegatabilityRatio({ name: "main", op: "configure", delegatabilityfigures: [830, 1000, 570] })));
    lines.push(describe(delegatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(delegatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(delegatabilityRatio({ name: "main", op: "configure", delegatabilityfigures: [830, 1000, 570] })));
    lines.push(attempt("bad-op", () => delegatabilityRatio({ name: "main", op: "peek" } as unknown as DelegatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => delegatabilityRatio({ name: "main", op: "configure", delegatabilityfigures: [830, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => delegatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-delegatabilityfigures", () => delegatabilityRatio({ name: "other", op: "configure", delegatabilityfigures: [] } as unknown as DelegatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => delegatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DelegatabilityRatioSpec)));
    lines.push(attempt("delegatabilityfigures-on-query", () => delegatabilityRatio({ name: "main", op: "query", delegatabilityfigures: [830, 1000, 570], probe: 1 } as unknown as DelegatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => delegatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => delegatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DelegatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => delegatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DelegatabilityRatioSpec)));
    lines.push(`clean ${describe(delegatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(delegatabilityRatio({ name: "main", op: "configure", delegatabilityfigures: [830, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DelegatabilityRatioSpec, DelegatabilityRatioResult>("delegatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DelegatabilityRatioSpec, DelegatabilityRatioResult>("delegatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-delegatabilityfigures", () =>
      trap<DelegatabilityRatioSpec, DelegatabilityRatioResult>("delegatabilityRatio", { name: "other", op: "configure", delegatabilityfigures: [] })));
    lines.push(`clean ${describe(delegatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(delegatabilityRatio({ name: "main", op: "configure", delegatabilityfigures: [830, 1000, 570] })));
    const g = gate({ question: "finish delegatability-ratio?" });
    const status = delegatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
