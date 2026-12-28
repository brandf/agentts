// referencability-ratio trap test workflow (sequence 2026-12-25ct slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  referencabilityRatio,
  type ReferencabilityRatioResult,
  type ReferencabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReferencabilityRatioInput { mode: string; label: string }
export interface ReferencabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReferencabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReferencabilityRatioInput,
): ReferencabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(referencabilityRatio({ name: "main", op: "configure", referencabilityfigures: [710, 1000, 380] })));
    lines.push(describe(referencabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(referencabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(referencabilityRatio({ name: "main", op: "configure", referencabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("bad-op", () => referencabilityRatio({ name: "main", op: "peek" } as unknown as ReferencabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => referencabilityRatio({ name: "main", op: "configure", referencabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("query-before-configure", () => referencabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-referencabilityfigures", () => referencabilityRatio({ name: "other", op: "configure", referencabilityfigures: [] } as unknown as ReferencabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => referencabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReferencabilityRatioSpec)));
    lines.push(attempt("referencabilityfigures-on-query", () => referencabilityRatio({ name: "main", op: "query", referencabilityfigures: [710, 1000, 380], probe: 1 } as unknown as ReferencabilityRatioSpec)));
    lines.push(attempt("secret-name", () => referencabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => referencabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReferencabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => referencabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReferencabilityRatioSpec)));
    lines.push(`clean ${describe(referencabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(referencabilityRatio({ name: "main", op: "configure", referencabilityfigures: [710, 1000, 380] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReferencabilityRatioSpec, ReferencabilityRatioResult>("referencabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReferencabilityRatioSpec, ReferencabilityRatioResult>("referencabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-referencabilityfigures", () =>
      trap<ReferencabilityRatioSpec, ReferencabilityRatioResult>("referencabilityRatio", { name: "other", op: "configure", referencabilityfigures: [] })));
    lines.push(`clean ${describe(referencabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(referencabilityRatio({ name: "main", op: "configure", referencabilityfigures: [710, 1000, 380] })));
    const g = gate({ question: "finish referencability-ratio?" });
    const status = referencabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
