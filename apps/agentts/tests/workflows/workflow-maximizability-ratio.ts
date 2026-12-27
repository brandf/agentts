// maximizability-ratio trap test workflow (sequence 2026-12-25bo slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  maximizabilityRatio,
  type MaximizabilityRatioResult,
  type MaximizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MaximizabilityRatioInput { mode: string; label: string }
export interface MaximizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MaximizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MaximizabilityRatioInput,
): MaximizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(maximizabilityRatio({ name: "main", op: "configure", maximizabilityfigures: [860, 1000, 630] })));
    lines.push(describe(maximizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(maximizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(maximizabilityRatio({ name: "main", op: "configure", maximizabilityfigures: [860, 1000, 630] })));
    lines.push(attempt("bad-op", () => maximizabilityRatio({ name: "main", op: "peek" } as unknown as MaximizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => maximizabilityRatio({ name: "main", op: "configure", maximizabilityfigures: [860, 1000, 630] })));
    lines.push(attempt("query-before-configure", () => maximizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-maximizabilityfigures", () => maximizabilityRatio({ name: "other", op: "configure", maximizabilityfigures: [] } as unknown as MaximizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => maximizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MaximizabilityRatioSpec)));
    lines.push(attempt("maximizabilityfigures-on-query", () => maximizabilityRatio({ name: "main", op: "query", maximizabilityfigures: [860, 1000, 630], probe: 1 } as unknown as MaximizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => maximizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => maximizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MaximizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => maximizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MaximizabilityRatioSpec)));
    lines.push(`clean ${describe(maximizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(maximizabilityRatio({ name: "main", op: "configure", maximizabilityfigures: [860, 1000, 630] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MaximizabilityRatioSpec, MaximizabilityRatioResult>("maximizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MaximizabilityRatioSpec, MaximizabilityRatioResult>("maximizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-maximizabilityfigures", () =>
      trap<MaximizabilityRatioSpec, MaximizabilityRatioResult>("maximizabilityRatio", { name: "other", op: "configure", maximizabilityfigures: [] })));
    lines.push(`clean ${describe(maximizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(maximizabilityRatio({ name: "main", op: "configure", maximizabilityfigures: [860, 1000, 630] })));
    const g = gate({ question: "finish maximizability-ratio?" });
    const status = maximizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
