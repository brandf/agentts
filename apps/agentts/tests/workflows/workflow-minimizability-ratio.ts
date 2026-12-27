// minimizability-ratio trap test workflow (sequence 2026-12-25bo slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  minimizabilityRatio,
  type MinimizabilityRatioResult,
  type MinimizabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MinimizabilityRatioInput { mode: string; label: string }
export interface MinimizabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MinimizabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MinimizabilityRatioInput,
): MinimizabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(minimizabilityRatio({ name: "main", op: "configure", minimizabilityfigures: [930, 1000, 760] })));
    lines.push(describe(minimizabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(minimizabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(minimizabilityRatio({ name: "main", op: "configure", minimizabilityfigures: [930, 1000, 760] })));
    lines.push(attempt("bad-op", () => minimizabilityRatio({ name: "main", op: "peek" } as unknown as MinimizabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => minimizabilityRatio({ name: "main", op: "configure", minimizabilityfigures: [930, 1000, 760] })));
    lines.push(attempt("query-before-configure", () => minimizabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-minimizabilityfigures", () => minimizabilityRatio({ name: "other", op: "configure", minimizabilityfigures: [] } as unknown as MinimizabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => minimizabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MinimizabilityRatioSpec)));
    lines.push(attempt("minimizabilityfigures-on-query", () => minimizabilityRatio({ name: "main", op: "query", minimizabilityfigures: [930, 1000, 760], probe: 1 } as unknown as MinimizabilityRatioSpec)));
    lines.push(attempt("secret-name", () => minimizabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => minimizabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MinimizabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => minimizabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MinimizabilityRatioSpec)));
    lines.push(`clean ${describe(minimizabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(minimizabilityRatio({ name: "main", op: "configure", minimizabilityfigures: [930, 1000, 760] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MinimizabilityRatioSpec, MinimizabilityRatioResult>("minimizabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MinimizabilityRatioSpec, MinimizabilityRatioResult>("minimizabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-minimizabilityfigures", () =>
      trap<MinimizabilityRatioSpec, MinimizabilityRatioResult>("minimizabilityRatio", { name: "other", op: "configure", minimizabilityfigures: [] })));
    lines.push(`clean ${describe(minimizabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(minimizabilityRatio({ name: "main", op: "configure", minimizabilityfigures: [930, 1000, 760] })));
    const g = gate({ question: "finish minimizability-ratio?" });
    const status = minimizabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
