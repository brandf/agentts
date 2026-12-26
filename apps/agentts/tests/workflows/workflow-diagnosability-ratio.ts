// diagnosability-ratio trap test workflow (sequence 2026-12-25bb slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  diagnosabilityRatio,
  type DiagnosabilityRatioResult,
  type DiagnosabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DiagnosabilityRatioInput { mode: string; label: string }
export interface DiagnosabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DiagnosabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DiagnosabilityRatioInput,
): DiagnosabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(diagnosabilityRatio({ name: "main", op: "configure", diagnosabilityfigures: [820, 1000, 700] })));
    lines.push(describe(diagnosabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(diagnosabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(diagnosabilityRatio({ name: "main", op: "configure", diagnosabilityfigures: [820, 1000, 700] })));
    lines.push(attempt("bad-op", () => diagnosabilityRatio({ name: "main", op: "peek" } as unknown as DiagnosabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => diagnosabilityRatio({ name: "main", op: "configure", diagnosabilityfigures: [820, 1000, 700] })));
    lines.push(attempt("query-before-configure", () => diagnosabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-diagnosabilityfigures", () => diagnosabilityRatio({ name: "other", op: "configure", diagnosabilityfigures: [] } as unknown as DiagnosabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => diagnosabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DiagnosabilityRatioSpec)));
    lines.push(attempt("diagnosabilityfigures-on-query", () => diagnosabilityRatio({ name: "main", op: "query", diagnosabilityfigures: [820, 1000, 700], probe: 1 } as unknown as DiagnosabilityRatioSpec)));
    lines.push(attempt("secret-name", () => diagnosabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => diagnosabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DiagnosabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => diagnosabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DiagnosabilityRatioSpec)));
    lines.push(`clean ${describe(diagnosabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(diagnosabilityRatio({ name: "main", op: "configure", diagnosabilityfigures: [820, 1000, 700] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DiagnosabilityRatioSpec, DiagnosabilityRatioResult>("diagnosabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DiagnosabilityRatioSpec, DiagnosabilityRatioResult>("diagnosabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-diagnosabilityfigures", () =>
      trap<DiagnosabilityRatioSpec, DiagnosabilityRatioResult>("diagnosabilityRatio", { name: "other", op: "configure", diagnosabilityfigures: [] })));
    lines.push(`clean ${describe(diagnosabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(diagnosabilityRatio({ name: "main", op: "configure", diagnosabilityfigures: [820, 1000, 700] })));
    const g = gate({ question: "finish diagnosability-ratio?" });
    const status = diagnosabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
