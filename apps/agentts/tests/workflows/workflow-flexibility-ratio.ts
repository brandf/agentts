// flexibility-ratio trap test workflow (sequence 2026-12-25bc slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  flexibilityRatio,
  type FlexibilityRatioResult,
  type FlexibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FlexibilityRatioInput { mode: string; label: string }
export interface FlexibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FlexibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FlexibilityRatioInput,
): FlexibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(flexibilityRatio({ name: "main", op: "configure", flexibilityfigures: [720, 1000, 580] })));
    lines.push(describe(flexibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(flexibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(flexibilityRatio({ name: "main", op: "configure", flexibilityfigures: [720, 1000, 580] })));
    lines.push(attempt("bad-op", () => flexibilityRatio({ name: "main", op: "peek" } as unknown as FlexibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => flexibilityRatio({ name: "main", op: "configure", flexibilityfigures: [720, 1000, 580] })));
    lines.push(attempt("query-before-configure", () => flexibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-flexibilityfigures", () => flexibilityRatio({ name: "other", op: "configure", flexibilityfigures: [] } as unknown as FlexibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => flexibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FlexibilityRatioSpec)));
    lines.push(attempt("flexibilityfigures-on-query", () => flexibilityRatio({ name: "main", op: "query", flexibilityfigures: [720, 1000, 580], probe: 1 } as unknown as FlexibilityRatioSpec)));
    lines.push(attempt("secret-name", () => flexibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => flexibilityRatio({ name: "main", op: "status", password: "x" } as unknown as FlexibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => flexibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FlexibilityRatioSpec)));
    lines.push(`clean ${describe(flexibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(flexibilityRatio({ name: "main", op: "configure", flexibilityfigures: [720, 1000, 580] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FlexibilityRatioSpec, FlexibilityRatioResult>("flexibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FlexibilityRatioSpec, FlexibilityRatioResult>("flexibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-flexibilityfigures", () =>
      trap<FlexibilityRatioSpec, FlexibilityRatioResult>("flexibilityRatio", { name: "other", op: "configure", flexibilityfigures: [] })));
    lines.push(`clean ${describe(flexibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(flexibilityRatio({ name: "main", op: "configure", flexibilityfigures: [720, 1000, 580] })));
    const g = gate({ question: "finish flexibility-ratio?" });
    const status = flexibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
