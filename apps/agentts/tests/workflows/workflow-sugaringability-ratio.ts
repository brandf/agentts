// sugaringability-ratio trap test workflow (sequence 2026-12-25dh slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sugaringabilityRatio,
  type SugaringabilityRatioResult,
  type SugaringabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SugaringabilityRatioInput { mode: string; label: string }
export interface SugaringabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SugaringabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SugaringabilityRatioInput,
): SugaringabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sugaringabilityRatio({ name: "main", op: "configure", sugaringabilityfigures: [920, 1000, 640] })));
    lines.push(describe(sugaringabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sugaringabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sugaringabilityRatio({ name: "main", op: "configure", sugaringabilityfigures: [920, 1000, 640] })));
    lines.push(attempt("bad-op", () => sugaringabilityRatio({ name: "main", op: "peek" } as unknown as SugaringabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => sugaringabilityRatio({ name: "main", op: "configure", sugaringabilityfigures: [920, 1000, 640] })));
    lines.push(attempt("query-before-configure", () => sugaringabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-sugaringabilityfigures", () => sugaringabilityRatio({ name: "other", op: "configure", sugaringabilityfigures: [] } as unknown as SugaringabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => sugaringabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SugaringabilityRatioSpec)));
    lines.push(attempt("sugaringabilityfigures-on-query", () => sugaringabilityRatio({ name: "main", op: "query", sugaringabilityfigures: [920, 1000, 640], probe: 1 } as unknown as SugaringabilityRatioSpec)));
    lines.push(attempt("secret-name", () => sugaringabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sugaringabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SugaringabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => sugaringabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SugaringabilityRatioSpec)));
    lines.push(`clean ${describe(sugaringabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sugaringabilityRatio({ name: "main", op: "configure", sugaringabilityfigures: [920, 1000, 640] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SugaringabilityRatioSpec, SugaringabilityRatioResult>("sugaringabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SugaringabilityRatioSpec, SugaringabilityRatioResult>("sugaringabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-sugaringabilityfigures", () =>
      trap<SugaringabilityRatioSpec, SugaringabilityRatioResult>("sugaringabilityRatio", { name: "other", op: "configure", sugaringabilityfigures: [] })));
    lines.push(`clean ${describe(sugaringabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sugaringabilityRatio({ name: "main", op: "configure", sugaringabilityfigures: [920, 1000, 640] })));
    const g = gate({ question: "finish sugaringability-ratio?" });
    const status = sugaringabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
