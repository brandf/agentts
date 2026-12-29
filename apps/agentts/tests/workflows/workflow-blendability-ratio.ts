// blendability-ratio trap test workflow (sequence 2026-12-25dj slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  blendabilityRatio,
  type BlendabilityRatioResult,
  type BlendabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BlendabilityRatioInput { mode: string; label: string }
export interface BlendabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BlendabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BlendabilityRatioInput,
): BlendabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(blendabilityRatio({ name: "main", op: "configure", blendabilityfigures: [820, 1000, 550] })));
    lines.push(describe(blendabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(blendabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(blendabilityRatio({ name: "main", op: "configure", blendabilityfigures: [820, 1000, 550] })));
    lines.push(attempt("bad-op", () => blendabilityRatio({ name: "main", op: "peek" } as unknown as BlendabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => blendabilityRatio({ name: "main", op: "configure", blendabilityfigures: [820, 1000, 550] })));
    lines.push(attempt("query-before-configure", () => blendabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-blendabilityfigures", () => blendabilityRatio({ name: "other", op: "configure", blendabilityfigures: [] } as unknown as BlendabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => blendabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BlendabilityRatioSpec)));
    lines.push(attempt("blendabilityfigures-on-query", () => blendabilityRatio({ name: "main", op: "query", blendabilityfigures: [820, 1000, 550], probe: 1 } as unknown as BlendabilityRatioSpec)));
    lines.push(attempt("secret-name", () => blendabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => blendabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BlendabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => blendabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BlendabilityRatioSpec)));
    lines.push(`clean ${describe(blendabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(blendabilityRatio({ name: "main", op: "configure", blendabilityfigures: [820, 1000, 550] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BlendabilityRatioSpec, BlendabilityRatioResult>("blendabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BlendabilityRatioSpec, BlendabilityRatioResult>("blendabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-blendabilityfigures", () =>
      trap<BlendabilityRatioSpec, BlendabilityRatioResult>("blendabilityRatio", { name: "other", op: "configure", blendabilityfigures: [] })));
    lines.push(`clean ${describe(blendabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(blendabilityRatio({ name: "main", op: "configure", blendabilityfigures: [820, 1000, 550] })));
    const g = gate({ question: "finish blendability-ratio?" });
    const status = blendabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
