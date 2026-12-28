// pressurecookability-ratio trap test workflow (sequence 2026-12-25de slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pressurecookabilityRatio,
  type PressurecookabilityRatioResult,
  type PressurecookabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PressurecookabilityRatioInput { mode: string; label: string }
export interface PressurecookabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PressurecookabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PressurecookabilityRatioInput,
): PressurecookabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pressurecookabilityRatio({ name: "main", op: "configure", pressurecookabilityfigures: [880, 1000, 530] })));
    lines.push(describe(pressurecookabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(pressurecookabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pressurecookabilityRatio({ name: "main", op: "configure", pressurecookabilityfigures: [880, 1000, 530] })));
    lines.push(attempt("bad-op", () => pressurecookabilityRatio({ name: "main", op: "peek" } as unknown as PressurecookabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => pressurecookabilityRatio({ name: "main", op: "configure", pressurecookabilityfigures: [880, 1000, 530] })));
    lines.push(attempt("query-before-configure", () => pressurecookabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pressurecookabilityfigures", () => pressurecookabilityRatio({ name: "other", op: "configure", pressurecookabilityfigures: [] } as unknown as PressurecookabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => pressurecookabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as PressurecookabilityRatioSpec)));
    lines.push(attempt("pressurecookabilityfigures-on-query", () => pressurecookabilityRatio({ name: "main", op: "query", pressurecookabilityfigures: [880, 1000, 530], probe: 1 } as unknown as PressurecookabilityRatioSpec)));
    lines.push(attempt("secret-name", () => pressurecookabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pressurecookabilityRatio({ name: "main", op: "status", password: "x" } as unknown as PressurecookabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => pressurecookabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as PressurecookabilityRatioSpec)));
    lines.push(`clean ${describe(pressurecookabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pressurecookabilityRatio({ name: "main", op: "configure", pressurecookabilityfigures: [880, 1000, 530] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PressurecookabilityRatioSpec, PressurecookabilityRatioResult>("pressurecookabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PressurecookabilityRatioSpec, PressurecookabilityRatioResult>("pressurecookabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-pressurecookabilityfigures", () =>
      trap<PressurecookabilityRatioSpec, PressurecookabilityRatioResult>("pressurecookabilityRatio", { name: "other", op: "configure", pressurecookabilityfigures: [] })));
    lines.push(`clean ${describe(pressurecookabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pressurecookabilityRatio({ name: "main", op: "configure", pressurecookabilityfigures: [880, 1000, 530] })));
    const g = gate({ question: "finish pressurecookability-ratio?" });
    const status = pressurecookabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
