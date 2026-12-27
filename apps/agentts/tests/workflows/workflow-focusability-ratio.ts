// focusability-ratio trap test workflow (sequence 2026-12-25bn slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  focusabilityRatio,
  type FocusabilityRatioResult,
  type FocusabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FocusabilityRatioInput { mode: string; label: string }
export interface FocusabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FocusabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FocusabilityRatioInput,
): FocusabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(focusabilityRatio({ name: "main", op: "configure", focusabilityfigures: [850, 1000, 640] })));
    lines.push(describe(focusabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(focusabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(focusabilityRatio({ name: "main", op: "configure", focusabilityfigures: [850, 1000, 640] })));
    lines.push(attempt("bad-op", () => focusabilityRatio({ name: "main", op: "peek" } as unknown as FocusabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => focusabilityRatio({ name: "main", op: "configure", focusabilityfigures: [850, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => focusabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-focusabilityfigures", () => focusabilityRatio({ name: "other", op: "configure", focusabilityfigures: [] } as unknown as FocusabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => focusabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FocusabilityRatioSpec)));
    lines.push(attempt("focusabilityfigures-on-query", () => focusabilityRatio({ name: "main", op: "query", focusabilityfigures: [850, 1000, 640], probe: 1 } as unknown as FocusabilityRatioSpec)));
    lines.push(attempt("secret-name", () => focusabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => focusabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FocusabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => focusabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FocusabilityRatioSpec)));
    lines.push(`clean ${describe(focusabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(focusabilityRatio({ name: "main", op: "configure", focusabilityfigures: [850, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FocusabilityRatioSpec, FocusabilityRatioResult>("focusabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FocusabilityRatioSpec, FocusabilityRatioResult>("focusabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-focusabilityfigures", () =>
      trap<FocusabilityRatioSpec, FocusabilityRatioResult>("focusabilityRatio", { name: "other", op: "configure", focusabilityfigures: [] })));
    lines.push(`clean ${describe(focusabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(focusabilityRatio({ name: "main", op: "configure", focusabilityfigures: [850, 1000, 640] })));
    const g = gate({ question: "finish focusability-ratio?" });
    const status = focusabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
