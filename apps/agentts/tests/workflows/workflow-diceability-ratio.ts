// diceability-ratio trap test workflow (sequence 2026-12-25di slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  diceabilityRatio,
  type DiceabilityRatioResult,
  type DiceabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiceabilityRatioInput { mode: string; label: string }
export interface DiceabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiceabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiceabilityRatioInput,
): DiceabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(diceabilityRatio({ name: "main", op: "configure", diceabilityfigures: [760, 1000, 470] })));
    lines.push(describe(diceabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(diceabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diceabilityRatio({ name: "main", op: "configure", diceabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("bad-op", () => diceabilityRatio({ name: "main", op: "peek" } as unknown as DiceabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => diceabilityRatio({ name: "main", op: "configure", diceabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => diceabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-diceabilityfigures", () => diceabilityRatio({ name: "other", op: "configure", diceabilityfigures: [] } as unknown as DiceabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => diceabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DiceabilityRatioSpec)));
    lines.push(attempt("diceabilityfigures-on-query", () => diceabilityRatio({ name: "main", op: "query", diceabilityfigures: [760, 1000, 470], probe: 1 } as unknown as DiceabilityRatioSpec)));
    lines.push(attempt("secret-name", () => diceabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => diceabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DiceabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => diceabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DiceabilityRatioSpec)));
    lines.push(`clean ${describe(diceabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diceabilityRatio({ name: "main", op: "configure", diceabilityfigures: [760, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiceabilityRatioSpec, DiceabilityRatioResult>("diceabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiceabilityRatioSpec, DiceabilityRatioResult>("diceabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-diceabilityfigures", () =>
      trap<DiceabilityRatioSpec, DiceabilityRatioResult>("diceabilityRatio", { name: "other", op: "configure", diceabilityfigures: [] })));
    lines.push(`clean ${describe(diceabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diceabilityRatio({ name: "main", op: "configure", diceabilityfigures: [760, 1000, 470] })));
    const g = gate({ question: "finish diceability-ratio?" });
    const status = diceabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
