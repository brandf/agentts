// quality-ratio trap test workflow (sequence 2026-12-25ax slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  qualityRatio,
  type QualityRatioResult,
  type QualityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QualityRatioInput { mode: string; label: string }
export interface QualityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QualityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QualityRatioInput,
): QualityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(qualityRatio({ name: "main", op: "configure", qualityfigures: [910, 1000, 840] })));
    lines.push(describe(qualityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(qualityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(qualityRatio({ name: "main", op: "configure", qualityfigures: [910, 1000, 840] })));
    lines.push(attempt("bad-op", () => qualityRatio({ name: "main", op: "peek" } as unknown as QualityRatioSpec)));
    lines.push(attempt("reconfigure", () => qualityRatio({ name: "main", op: "configure", qualityfigures: [910, 1000, 840] })));
    lines.push(attempt("query-before-configure", () => qualityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-qualityfigures", () => qualityRatio({ name: "other", op: "configure", qualityfigures: [] } as unknown as QualityRatioSpec)));
    lines.push(attempt("bad-probe", () => qualityRatio({ name: "main", op: "query", probe: 0 } as unknown as QualityRatioSpec)));
    lines.push(attempt("qualityfigures-on-query", () => qualityRatio({ name: "main", op: "query", qualityfigures: [910, 1000, 840], probe: 1 } as unknown as QualityRatioSpec)));
    lines.push(attempt("secret-name", () => qualityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => qualityRatio({ name: "main", op: "status", password: "x" } as unknown as QualityRatioSpec)));
    lines.push(attempt("unknown-field", () => qualityRatio({ name: "main", op: "status", retries: 3 } as unknown as QualityRatioSpec)));
    lines.push(`clean ${describe(qualityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(qualityRatio({ name: "main", op: "configure", qualityfigures: [910, 1000, 840] })));
    lines.push(attempt("direct-garbage", () =>
      trap<QualityRatioSpec, QualityRatioResult>("qualityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QualityRatioSpec, QualityRatioResult>("qualityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-qualityfigures", () =>
      trap<QualityRatioSpec, QualityRatioResult>("qualityRatio", { name: "other", op: "configure", qualityfigures: [] })));
    lines.push(`clean ${describe(qualityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(qualityRatio({ name: "main", op: "configure", qualityfigures: [910, 1000, 840] })));
    const g = gate({ question: "finish quality-ratio?" });
    const status = qualityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
