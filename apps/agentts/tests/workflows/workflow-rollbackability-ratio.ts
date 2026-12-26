// rollbackability-ratio trap test workflow (sequence 2026-12-25bf slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rollbackabilityRatio,
  type RollbackabilityRatioResult,
  type RollbackabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RollbackabilityRatioInput { mode: string; label: string }
export interface RollbackabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RollbackabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RollbackabilityRatioInput,
): RollbackabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rollbackabilityRatio({ name: "main", op: "configure", rollbackabilityfigures: [790, 1000, 580] })));
    lines.push(describe(rollbackabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rollbackabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rollbackabilityRatio({ name: "main", op: "configure", rollbackabilityfigures: [790, 1000, 580] })));
    lines.push(attempt("bad-op", () => rollbackabilityRatio({ name: "main", op: "peek" } as unknown as RollbackabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => rollbackabilityRatio({ name: "main", op: "configure", rollbackabilityfigures: [790, 1000, 580] })));
    lines.push(attempt("query-before-configure", () => rollbackabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rollbackabilityfigures", () => rollbackabilityRatio({ name: "other", op: "configure", rollbackabilityfigures: [] } as unknown as RollbackabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => rollbackabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RollbackabilityRatioSpec)));
    lines.push(attempt("rollbackabilityfigures-on-query", () => rollbackabilityRatio({ name: "main", op: "query", rollbackabilityfigures: [790, 1000, 580], probe: 1 } as unknown as RollbackabilityRatioSpec)));
    lines.push(attempt("secret-name", () => rollbackabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rollbackabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RollbackabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => rollbackabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RollbackabilityRatioSpec)));
    lines.push(`clean ${describe(rollbackabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rollbackabilityRatio({ name: "main", op: "configure", rollbackabilityfigures: [790, 1000, 580] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RollbackabilityRatioSpec, RollbackabilityRatioResult>("rollbackabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RollbackabilityRatioSpec, RollbackabilityRatioResult>("rollbackabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rollbackabilityfigures", () =>
      trap<RollbackabilityRatioSpec, RollbackabilityRatioResult>("rollbackabilityRatio", { name: "other", op: "configure", rollbackabilityfigures: [] })));
    lines.push(`clean ${describe(rollbackabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rollbackabilityRatio({ name: "main", op: "configure", rollbackabilityfigures: [790, 1000, 580] })));
    const g = gate({ question: "finish rollbackability-ratio?" });
    const status = rollbackabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
