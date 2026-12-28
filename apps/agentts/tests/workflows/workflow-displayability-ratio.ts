// displayability-ratio trap test workflow (sequence 2026-12-25cz slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  displayabilityRatio,
  type DisplayabilityRatioResult,
  type DisplayabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DisplayabilityRatioInput { mode: string; label: string }
export interface DisplayabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DisplayabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DisplayabilityRatioInput,
): DisplayabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(displayabilityRatio({ name: "main", op: "configure", displayabilityfigures: [880, 1000, 540] })));
    lines.push(describe(displayabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(displayabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(displayabilityRatio({ name: "main", op: "configure", displayabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("bad-op", () => displayabilityRatio({ name: "main", op: "peek" } as unknown as DisplayabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => displayabilityRatio({ name: "main", op: "configure", displayabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => displayabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-displayabilityfigures", () => displayabilityRatio({ name: "other", op: "configure", displayabilityfigures: [] } as unknown as DisplayabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => displayabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DisplayabilityRatioSpec)));
    lines.push(attempt("displayabilityfigures-on-query", () => displayabilityRatio({ name: "main", op: "query", displayabilityfigures: [880, 1000, 540], probe: 1 } as unknown as DisplayabilityRatioSpec)));
    lines.push(attempt("secret-name", () => displayabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => displayabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DisplayabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => displayabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DisplayabilityRatioSpec)));
    lines.push(`clean ${describe(displayabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(displayabilityRatio({ name: "main", op: "configure", displayabilityfigures: [880, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DisplayabilityRatioSpec, DisplayabilityRatioResult>("displayabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DisplayabilityRatioSpec, DisplayabilityRatioResult>("displayabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-displayabilityfigures", () =>
      trap<DisplayabilityRatioSpec, DisplayabilityRatioResult>("displayabilityRatio", { name: "other", op: "configure", displayabilityfigures: [] })));
    lines.push(`clean ${describe(displayabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(displayabilityRatio({ name: "main", op: "configure", displayabilityfigures: [880, 1000, 540] })));
    const g = gate({ question: "finish displayability-ratio?" });
    const status = displayabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
