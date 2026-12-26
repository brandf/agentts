// shardability-ratio trap test workflow (sequence 2026-12-25bg slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  shardabilityRatio,
  type ShardabilityRatioResult,
  type ShardabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ShardabilityRatioInput { mode: string; label: string }
export interface ShardabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ShardabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ShardabilityRatioInput,
): ShardabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(shardabilityRatio({ name: "main", op: "configure", shardabilityfigures: [690, 1000, 450] })));
    lines.push(describe(shardabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(shardabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(shardabilityRatio({ name: "main", op: "configure", shardabilityfigures: [690, 1000, 450] })));
    lines.push(attempt("bad-op", () => shardabilityRatio({ name: "main", op: "peek" } as unknown as ShardabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => shardabilityRatio({ name: "main", op: "configure", shardabilityfigures: [690, 1000, 450] })));
    lines.push(attempt("query-before-configure", () => shardabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-shardabilityfigures", () => shardabilityRatio({ name: "other", op: "configure", shardabilityfigures: [] } as unknown as ShardabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => shardabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ShardabilityRatioSpec)));
    lines.push(attempt("shardabilityfigures-on-query", () => shardabilityRatio({ name: "main", op: "query", shardabilityfigures: [690, 1000, 450], probe: 1 } as unknown as ShardabilityRatioSpec)));
    lines.push(attempt("secret-name", () => shardabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => shardabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ShardabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => shardabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ShardabilityRatioSpec)));
    lines.push(`clean ${describe(shardabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(shardabilityRatio({ name: "main", op: "configure", shardabilityfigures: [690, 1000, 450] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ShardabilityRatioSpec, ShardabilityRatioResult>("shardabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ShardabilityRatioSpec, ShardabilityRatioResult>("shardabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-shardabilityfigures", () =>
      trap<ShardabilityRatioSpec, ShardabilityRatioResult>("shardabilityRatio", { name: "other", op: "configure", shardabilityfigures: [] })));
    lines.push(`clean ${describe(shardabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(shardabilityRatio({ name: "main", op: "configure", shardabilityfigures: [690, 1000, 450] })));
    const g = gate({ question: "finish shardability-ratio?" });
    const status = shardabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
