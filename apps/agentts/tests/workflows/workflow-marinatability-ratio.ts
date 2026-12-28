// marinatability-ratio trap test workflow (sequence 2026-12-25dg slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  marinatabilityRatio,
  type MarinatabilityRatioResult,
  type MarinatabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MarinatabilityRatioInput { mode: string; label: string }
export interface MarinatabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MarinatabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MarinatabilityRatioInput,
): MarinatabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(marinatabilityRatio({ name: "main", op: "configure", marinatabilityfigures: [770, 1000, 420] })));
    lines.push(describe(marinatabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(marinatabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(marinatabilityRatio({ name: "main", op: "configure", marinatabilityfigures: [770, 1000, 420] })));
    lines.push(attempt("bad-op", () => marinatabilityRatio({ name: "main", op: "peek" } as unknown as MarinatabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => marinatabilityRatio({ name: "main", op: "configure", marinatabilityfigures: [770, 1000, 420] })));
    lines.push(attempt("query-before-configure", () => marinatabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-marinatabilityfigures", () => marinatabilityRatio({ name: "other", op: "configure", marinatabilityfigures: [] } as unknown as MarinatabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => marinatabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MarinatabilityRatioSpec)));
    lines.push(attempt("marinatabilityfigures-on-query", () => marinatabilityRatio({ name: "main", op: "query", marinatabilityfigures: [770, 1000, 420], probe: 1 } as unknown as MarinatabilityRatioSpec)));
    lines.push(attempt("secret-name", () => marinatabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => marinatabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MarinatabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => marinatabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MarinatabilityRatioSpec)));
    lines.push(`clean ${describe(marinatabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(marinatabilityRatio({ name: "main", op: "configure", marinatabilityfigures: [770, 1000, 420] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MarinatabilityRatioSpec, MarinatabilityRatioResult>("marinatabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MarinatabilityRatioSpec, MarinatabilityRatioResult>("marinatabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-marinatabilityfigures", () =>
      trap<MarinatabilityRatioSpec, MarinatabilityRatioResult>("marinatabilityRatio", { name: "other", op: "configure", marinatabilityfigures: [] })));
    lines.push(`clean ${describe(marinatabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(marinatabilityRatio({ name: "main", op: "configure", marinatabilityfigures: [770, 1000, 420] })));
    const g = gate({ question: "finish marinatability-ratio?" });
    const status = marinatabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
