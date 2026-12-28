// deepfryability-ratio trap test workflow (sequence 2026-12-25de slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  deepfryabilityRatio,
  type DeepfryabilityRatioResult,
  type DeepfryabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DeepfryabilityRatioInput { mode: string; label: string }
export interface DeepfryabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DeepfryabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DeepfryabilityRatioInput,
): DeepfryabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(deepfryabilityRatio({ name: "main", op: "configure", deepfryabilityfigures: [780, 1000, 410] })));
    lines.push(describe(deepfryabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(deepfryabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(deepfryabilityRatio({ name: "main", op: "configure", deepfryabilityfigures: [780, 1000, 410] })));
    lines.push(attempt("bad-op", () => deepfryabilityRatio({ name: "main", op: "peek" } as unknown as DeepfryabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => deepfryabilityRatio({ name: "main", op: "configure", deepfryabilityfigures: [780, 1000, 410] })));
    lines.push(attempt("query-before-configure", () => deepfryabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-deepfryabilityfigures", () => deepfryabilityRatio({ name: "other", op: "configure", deepfryabilityfigures: [] } as unknown as DeepfryabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => deepfryabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DeepfryabilityRatioSpec)));
    lines.push(attempt("deepfryabilityfigures-on-query", () => deepfryabilityRatio({ name: "main", op: "query", deepfryabilityfigures: [780, 1000, 410], probe: 1 } as unknown as DeepfryabilityRatioSpec)));
    lines.push(attempt("secret-name", () => deepfryabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => deepfryabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DeepfryabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => deepfryabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DeepfryabilityRatioSpec)));
    lines.push(`clean ${describe(deepfryabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(deepfryabilityRatio({ name: "main", op: "configure", deepfryabilityfigures: [780, 1000, 410] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DeepfryabilityRatioSpec, DeepfryabilityRatioResult>("deepfryabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DeepfryabilityRatioSpec, DeepfryabilityRatioResult>("deepfryabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-deepfryabilityfigures", () =>
      trap<DeepfryabilityRatioSpec, DeepfryabilityRatioResult>("deepfryabilityRatio", { name: "other", op: "configure", deepfryabilityfigures: [] })));
    lines.push(`clean ${describe(deepfryabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(deepfryabilityRatio({ name: "main", op: "configure", deepfryabilityfigures: [780, 1000, 410] })));
    const g = gate({ question: "finish deepfryability-ratio?" });
    const status = deepfryabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
