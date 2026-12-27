// comparability-ratio trap test workflow (sequence 2026-12-25bt slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  comparabilityRatio,
  type ComparabilityRatioResult,
  type ComparabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ComparabilityRatioInput { mode: string; label: string }
export interface ComparabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ComparabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ComparabilityRatioInput,
): ComparabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(comparabilityRatio({ name: "main", op: "configure", comparabilityfigures: [740, 1000, 430] })));
    lines.push(describe(comparabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(comparabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(comparabilityRatio({ name: "main", op: "configure", comparabilityfigures: [740, 1000, 430] })));
    lines.push(attempt("bad-op", () => comparabilityRatio({ name: "main", op: "peek" } as unknown as ComparabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => comparabilityRatio({ name: "main", op: "configure", comparabilityfigures: [740, 1000, 430] })));
    lines.push(attempt("query-before-configure", () => comparabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-comparabilityfigures", () => comparabilityRatio({ name: "other", op: "configure", comparabilityfigures: [] } as unknown as ComparabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => comparabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ComparabilityRatioSpec)));
    lines.push(attempt("comparabilityfigures-on-query", () => comparabilityRatio({ name: "main", op: "query", comparabilityfigures: [740, 1000, 430], probe: 1 } as unknown as ComparabilityRatioSpec)));
    lines.push(attempt("secret-name", () => comparabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => comparabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ComparabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => comparabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ComparabilityRatioSpec)));
    lines.push(`clean ${describe(comparabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(comparabilityRatio({ name: "main", op: "configure", comparabilityfigures: [740, 1000, 430] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ComparabilityRatioSpec, ComparabilityRatioResult>("comparabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ComparabilityRatioSpec, ComparabilityRatioResult>("comparabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-comparabilityfigures", () =>
      trap<ComparabilityRatioSpec, ComparabilityRatioResult>("comparabilityRatio", { name: "other", op: "configure", comparabilityfigures: [] })));
    lines.push(`clean ${describe(comparabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(comparabilityRatio({ name: "main", op: "configure", comparabilityfigures: [740, 1000, 430] })));
    const g = gate({ question: "finish comparability-ratio?" });
    const status = comparabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
