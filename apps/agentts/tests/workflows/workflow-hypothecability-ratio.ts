// hypothecability-ratio trap test workflow (sequence 2026-12-25cf slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hypothecabilityRatio,
  type HypothecabilityRatioResult,
  type HypothecabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HypothecabilityRatioInput { mode: string; label: string }
export interface HypothecabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HypothecabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HypothecabilityRatioInput,
): HypothecabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hypothecabilityRatio({ name: "main", op: "configure", hypothecabilityfigures: [720, 1000, 380] })));
    lines.push(describe(hypothecabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hypothecabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hypothecabilityRatio({ name: "main", op: "configure", hypothecabilityfigures: [720, 1000, 380] })));
    lines.push(attempt("bad-op", () => hypothecabilityRatio({ name: "main", op: "peek" } as unknown as HypothecabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => hypothecabilityRatio({ name: "main", op: "configure", hypothecabilityfigures: [720, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => hypothecabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-hypothecabilityfigures", () => hypothecabilityRatio({ name: "other", op: "configure", hypothecabilityfigures: [] } as unknown as HypothecabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => hypothecabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as HypothecabilityRatioSpec)));
    lines.push(attempt("hypothecabilityfigures-on-query", () => hypothecabilityRatio({ name: "main", op: "query", hypothecabilityfigures: [720, 1000, 380], probe: 1 } as unknown as HypothecabilityRatioSpec)));
    lines.push(attempt("secret-name", () => hypothecabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hypothecabilityRatio({ name: "main", op: "status", password: "x" } as unknown as HypothecabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => hypothecabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as HypothecabilityRatioSpec)));
    lines.push(`clean ${describe(hypothecabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hypothecabilityRatio({ name: "main", op: "configure", hypothecabilityfigures: [720, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<HypothecabilityRatioSpec, HypothecabilityRatioResult>("hypothecabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HypothecabilityRatioSpec, HypothecabilityRatioResult>("hypothecabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-hypothecabilityfigures", () =>
      trap<HypothecabilityRatioSpec, HypothecabilityRatioResult>("hypothecabilityRatio", { name: "other", op: "configure", hypothecabilityfigures: [] })));
    lines.push(`clean ${describe(hypothecabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hypothecabilityRatio({ name: "main", op: "configure", hypothecabilityfigures: [720, 1000, 380] })));
    const g = gate({ question: "finish hypothecability-ratio?" });
    const status = hypothecabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
