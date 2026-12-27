// bondability-ratio trap test workflow (sequence 2026-12-25cf slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bondabilityRatio,
  type BondabilityRatioResult,
  type BondabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BondabilityRatioInput { mode: string; label: string }
export interface BondabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BondabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BondabilityRatioInput,
): BondabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bondabilityRatio({ name: "main", op: "configure", bondabilityfigures: [790, 1000, 430] })));
    lines.push(describe(bondabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bondabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bondabilityRatio({ name: "main", op: "configure", bondabilityfigures: [790, 1000, 430] })));
    lines.push(attempt("bad-op", () => bondabilityRatio({ name: "main", op: "peek" } as unknown as BondabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => bondabilityRatio({ name: "main", op: "configure", bondabilityfigures: [790, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => bondabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bondabilityfigures", () => bondabilityRatio({ name: "other", op: "configure", bondabilityfigures: [] } as unknown as BondabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => bondabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BondabilityRatioSpec)));
    lines.push(attempt("bondabilityfigures-on-query", () => bondabilityRatio({ name: "main", op: "query", bondabilityfigures: [790, 1000, 430], probe: 1 } as unknown as BondabilityRatioSpec)));
    lines.push(attempt("secret-name", () => bondabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bondabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BondabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => bondabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BondabilityRatioSpec)));
    lines.push(`clean ${describe(bondabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bondabilityRatio({ name: "main", op: "configure", bondabilityfigures: [790, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BondabilityRatioSpec, BondabilityRatioResult>("bondabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BondabilityRatioSpec, BondabilityRatioResult>("bondabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bondabilityfigures", () =>
      trap<BondabilityRatioSpec, BondabilityRatioResult>("bondabilityRatio", { name: "other", op: "configure", bondabilityfigures: [] })));
    lines.push(`clean ${describe(bondabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bondabilityRatio({ name: "main", op: "configure", bondabilityfigures: [790, 1000, 430] })));
    const g = gate({ question: "finish bondability-ratio?" });
    const status = bondabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
