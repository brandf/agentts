// estimability-ratio trap test workflow (sequence 2026-12-25cq slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  estimabilityRatio,
  type EstimabilityRatioResult,
  type EstimabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EstimabilityRatioInput { mode: string; label: string }
export interface EstimabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EstimabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EstimabilityRatioInput,
): EstimabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(estimabilityRatio({ name: "main", op: "configure", estimabilityfigures: [680, 1000, 390] })));
    lines.push(describe(estimabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(estimabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(estimabilityRatio({ name: "main", op: "configure", estimabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("bad-op", () => estimabilityRatio({ name: "main", op: "peek" } as unknown as EstimabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => estimabilityRatio({ name: "main", op: "configure", estimabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("query-before-configure", () => estimabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-estimabilityfigures", () => estimabilityRatio({ name: "other", op: "configure", estimabilityfigures: [] } as unknown as EstimabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => estimabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as EstimabilityRatioSpec)));
    lines.push(attempt("estimabilityfigures-on-query", () => estimabilityRatio({ name: "main", op: "query", estimabilityfigures: [680, 1000, 390], probe: 1 } as unknown as EstimabilityRatioSpec)));
    lines.push(attempt("secret-name", () => estimabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => estimabilityRatio({ name: "main", op: "status", password: "x" } as unknown as EstimabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => estimabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as EstimabilityRatioSpec)));
    lines.push(`clean ${describe(estimabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(estimabilityRatio({ name: "main", op: "configure", estimabilityfigures: [680, 1000, 390] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EstimabilityRatioSpec, EstimabilityRatioResult>("estimabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EstimabilityRatioSpec, EstimabilityRatioResult>("estimabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-estimabilityfigures", () =>
      trap<EstimabilityRatioSpec, EstimabilityRatioResult>("estimabilityRatio", { name: "other", op: "configure", estimabilityfigures: [] })));
    lines.push(`clean ${describe(estimabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(estimabilityRatio({ name: "main", op: "configure", estimabilityfigures: [680, 1000, 390] })));
    const g = gate({ question: "finish estimability-ratio?" });
    const status = estimabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
