// sidak-correction trap test workflow (PM 2026-12-25d slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  sidakCorrection,
  type SidakCorrectionResult,
  type SidakCorrectionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SidakCorrectionInput { mode: string; label: string }
export interface SidakCorrectionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SidakCorrectionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SidakCorrectionInput,
): SidakCorrectionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(sidakCorrection({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(describe(sidakCorrection({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(sidakCorrection({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(sidakCorrection({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("bad-op", () => sidakCorrection({ name: "main", op: "peek" } as unknown as SidakCorrectionSpec)));
    lines.push(attempt("reconfigure", () => sidakCorrection({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("query-before-configure", () => sidakCorrection({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-pvalues", () => sidakCorrection({ name: "other", op: "configure", pvalues: [0.01], alpha: 0.05 } as unknown as SidakCorrectionSpec)));
    lines.push(attempt("bad-alpha", () => sidakCorrection({ name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 } as unknown as SidakCorrectionSpec)));
    lines.push(attempt("bad-probe", () => sidakCorrection({ name: "main", op: "query", probe: 0 } as unknown as SidakCorrectionSpec)));
    lines.push(attempt("pvalues-on-query", () => sidakCorrection({ name: "main", op: "query", pvalues: [0.01, 0.04, 0.03, 0.005], probe: 1 } as unknown as SidakCorrectionSpec)));
    lines.push(attempt("secret-name", () => sidakCorrection({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => sidakCorrection({ name: "main", op: "status", password: "x" } as unknown as SidakCorrectionSpec)));
    lines.push(attempt("unknown-field", () => sidakCorrection({ name: "main", op: "status", retries: 3 } as unknown as SidakCorrectionSpec)));
    lines.push(`clean ${describe(sidakCorrection({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(sidakCorrection({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SidakCorrectionSpec, SidakCorrectionResult>("sidakCorrection", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SidakCorrectionSpec, SidakCorrectionResult>("sidakCorrection", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-alpha", () =>
      trap<SidakCorrectionSpec, SidakCorrectionResult>("sidakCorrection", { name: "other", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 2 })));
    lines.push(`clean ${describe(sidakCorrection({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(sidakCorrection({ name: "main", op: "configure", pvalues: [0.01, 0.04, 0.03, 0.005], alpha: 0.05 })));
    const g = gate({ question: "finish sidak-correction?" });
    const status = sidakCorrection({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
