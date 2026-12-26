// inspectability-ratio trap test workflow (sequence 2026-12-25be slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  inspectabilityRatio,
  type InspectabilityRatioResult,
  type InspectabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InspectabilityRatioInput { mode: string; label: string }
export interface InspectabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InspectabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: InspectabilityRatioInput,
): InspectabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(inspectabilityRatio({ name: "main", op: "configure", inspectabilityfigures: [830, 1000, 670] })));
    lines.push(describe(inspectabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(inspectabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(inspectabilityRatio({ name: "main", op: "configure", inspectabilityfigures: [830, 1000, 670] })));
    lines.push(attempt("bad-op", () => inspectabilityRatio({ name: "main", op: "peek" } as unknown as InspectabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => inspectabilityRatio({ name: "main", op: "configure", inspectabilityfigures: [830, 1000, 670] })));
    lines.push(attempt("query-before-configure", () => inspectabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-inspectabilityfigures", () => inspectabilityRatio({ name: "other", op: "configure", inspectabilityfigures: [] } as unknown as InspectabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => inspectabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as InspectabilityRatioSpec)));
    lines.push(attempt("inspectabilityfigures-on-query", () => inspectabilityRatio({ name: "main", op: "query", inspectabilityfigures: [830, 1000, 670], probe: 1 } as unknown as InspectabilityRatioSpec)));
    lines.push(attempt("secret-name", () => inspectabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => inspectabilityRatio({ name: "main", op: "status", password: "x" } as unknown as InspectabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => inspectabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as InspectabilityRatioSpec)));
    lines.push(`clean ${describe(inspectabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(inspectabilityRatio({ name: "main", op: "configure", inspectabilityfigures: [830, 1000, 670] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InspectabilityRatioSpec, InspectabilityRatioResult>("inspectabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InspectabilityRatioSpec, InspectabilityRatioResult>("inspectabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-inspectabilityfigures", () =>
      trap<InspectabilityRatioSpec, InspectabilityRatioResult>("inspectabilityRatio", { name: "other", op: "configure", inspectabilityfigures: [] })));
    lines.push(`clean ${describe(inspectabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(inspectabilityRatio({ name: "main", op: "configure", inspectabilityfigures: [830, 1000, 670] })));
    const g = gate({ question: "finish inspectability-ratio?" });
    const status = inspectabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
