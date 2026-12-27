// augmentability-ratio trap test workflow (sequence 2026-12-25bx slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  augmentabilityRatio,
  type AugmentabilityRatioResult,
  type AugmentabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AugmentabilityRatioInput { mode: string; label: string }
export interface AugmentabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AugmentabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AugmentabilityRatioInput,
): AugmentabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(augmentabilityRatio({ name: "main", op: "configure", augmentabilityfigures: [780, 1000, 470] })));
    lines.push(describe(augmentabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(augmentabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(augmentabilityRatio({ name: "main", op: "configure", augmentabilityfigures: [780, 1000, 470] })));
    lines.push(attempt("bad-op", () => augmentabilityRatio({ name: "main", op: "peek" } as unknown as AugmentabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => augmentabilityRatio({ name: "main", op: "configure", augmentabilityfigures: [780, 1000, 470] })));
    lines.push(attempt("query-before-configure", () => augmentabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-augmentabilityfigures", () => augmentabilityRatio({ name: "other", op: "configure", augmentabilityfigures: [] } as unknown as AugmentabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => augmentabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as AugmentabilityRatioSpec)));
    lines.push(attempt("augmentabilityfigures-on-query", () => augmentabilityRatio({ name: "main", op: "query", augmentabilityfigures: [780, 1000, 470], probe: 1 } as unknown as AugmentabilityRatioSpec)));
    lines.push(attempt("secret-name", () => augmentabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => augmentabilityRatio({ name: "main", op: "status", password: "x" } as unknown as AugmentabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => augmentabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as AugmentabilityRatioSpec)));
    lines.push(`clean ${describe(augmentabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(augmentabilityRatio({ name: "main", op: "configure", augmentabilityfigures: [780, 1000, 470] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AugmentabilityRatioSpec, AugmentabilityRatioResult>("augmentabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AugmentabilityRatioSpec, AugmentabilityRatioResult>("augmentabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-augmentabilityfigures", () =>
      trap<AugmentabilityRatioSpec, AugmentabilityRatioResult>("augmentabilityRatio", { name: "other", op: "configure", augmentabilityfigures: [] })));
    lines.push(`clean ${describe(augmentabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(augmentabilityRatio({ name: "main", op: "configure", augmentabilityfigures: [780, 1000, 470] })));
    const g = gate({ question: "finish augmentability-ratio?" });
    const status = augmentabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
