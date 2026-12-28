// bottlingability-ratio trap test workflow (sequence 2026-12-25dg slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bottlingabilityRatio,
  type BottlingabilityRatioResult,
  type BottlingabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BottlingabilityRatioInput { mode: string; label: string }
export interface BottlingabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BottlingabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BottlingabilityRatioInput,
): BottlingabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bottlingabilityRatio({ name: "main", op: "configure", bottlingabilityfigures: [910, 1000, 600] })));
    lines.push(describe(bottlingabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(bottlingabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bottlingabilityRatio({ name: "main", op: "configure", bottlingabilityfigures: [910, 1000, 600] })));
    lines.push(attempt("bad-op", () => bottlingabilityRatio({ name: "main", op: "peek" } as unknown as BottlingabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => bottlingabilityRatio({ name: "main", op: "configure", bottlingabilityfigures: [910, 1000, 600] })));
    lines.push(attempt("query-before-configure", () => bottlingabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-bottlingabilityfigures", () => bottlingabilityRatio({ name: "other", op: "configure", bottlingabilityfigures: [] } as unknown as BottlingabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => bottlingabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BottlingabilityRatioSpec)));
    lines.push(attempt("bottlingabilityfigures-on-query", () => bottlingabilityRatio({ name: "main", op: "query", bottlingabilityfigures: [910, 1000, 600], probe: 1 } as unknown as BottlingabilityRatioSpec)));
    lines.push(attempt("secret-name", () => bottlingabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bottlingabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BottlingabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => bottlingabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BottlingabilityRatioSpec)));
    lines.push(`clean ${describe(bottlingabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bottlingabilityRatio({ name: "main", op: "configure", bottlingabilityfigures: [910, 1000, 600] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BottlingabilityRatioSpec, BottlingabilityRatioResult>("bottlingabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BottlingabilityRatioSpec, BottlingabilityRatioResult>("bottlingabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-bottlingabilityfigures", () =>
      trap<BottlingabilityRatioSpec, BottlingabilityRatioResult>("bottlingabilityRatio", { name: "other", op: "configure", bottlingabilityfigures: [] })));
    lines.push(`clean ${describe(bottlingabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bottlingabilityRatio({ name: "main", op: "configure", bottlingabilityfigures: [910, 1000, 600] })));
    const g = gate({ question: "finish bottlingability-ratio?" });
    const status = bottlingabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
