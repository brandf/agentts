// groundability-ratio trap test workflow (sequence 2026-12-25by slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  groundabilityRatio,
  type GroundabilityRatioResult,
  type GroundabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GroundabilityRatioInput { mode: string; label: string }
export interface GroundabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GroundabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GroundabilityRatioInput,
): GroundabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(groundabilityRatio({ name: "main", op: "configure", groundabilityfigures: [680, 1000, 390] })));
    lines.push(describe(groundabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(groundabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(groundabilityRatio({ name: "main", op: "configure", groundabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("bad-op", () => groundabilityRatio({ name: "main", op: "peek" } as unknown as GroundabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => groundabilityRatio({ name: "main", op: "configure", groundabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => groundabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groundabilityfigures", () => groundabilityRatio({ name: "other", op: "configure", groundabilityfigures: [] } as unknown as GroundabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => groundabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as GroundabilityRatioSpec)));
    lines.push(attempt("groundabilityfigures-on-query", () => groundabilityRatio({ name: "main", op: "query", groundabilityfigures: [680, 1000, 390], probe: 1 } as unknown as GroundabilityRatioSpec)));
    lines.push(attempt("secret-name", () => groundabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => groundabilityRatio({ name: "main", op: "status", password: "x" } as unknown as GroundabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => groundabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as GroundabilityRatioSpec)));
    lines.push(`clean ${describe(groundabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(groundabilityRatio({ name: "main", op: "configure", groundabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<GroundabilityRatioSpec, GroundabilityRatioResult>("groundabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GroundabilityRatioSpec, GroundabilityRatioResult>("groundabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groundabilityfigures", () =>
      trap<GroundabilityRatioSpec, GroundabilityRatioResult>("groundabilityRatio", { name: "other", op: "configure", groundabilityfigures: [] })));
    lines.push(`clean ${describe(groundabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(groundabilityRatio({ name: "main", op: "configure", groundabilityfigures: [680, 1000, 390] })));
    const g = gate({ question: "finish groundability-ratio?" });
    const status = groundabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
