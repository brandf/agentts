// distillability-ratio trap test workflow (sequence 2026-12-25bw slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  distillabilityRatio,
  type DistillabilityRatioResult,
  type DistillabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DistillabilityRatioInput { mode: string; label: string }
export interface DistillabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DistillabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DistillabilityRatioInput,
): DistillabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(distillabilityRatio({ name: "main", op: "configure", distillabilityfigures: [930, 1000, 670] })));
    lines.push(describe(distillabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(distillabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(distillabilityRatio({ name: "main", op: "configure", distillabilityfigures: [930, 1000, 670] })));
    lines.push(attempt("bad-op", () => distillabilityRatio({ name: "main", op: "peek" } as unknown as DistillabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => distillabilityRatio({ name: "main", op: "configure", distillabilityfigures: [930, 1000, 670] })));
    lines.push(attempt("query-before-configure", () => distillabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-distillabilityfigures", () => distillabilityRatio({ name: "other", op: "configure", distillabilityfigures: [] } as unknown as DistillabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => distillabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DistillabilityRatioSpec)));
    lines.push(attempt("distillabilityfigures-on-query", () => distillabilityRatio({ name: "main", op: "query", distillabilityfigures: [930, 1000, 670], probe: 1 } as unknown as DistillabilityRatioSpec)));
    lines.push(attempt("secret-name", () => distillabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => distillabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DistillabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => distillabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DistillabilityRatioSpec)));
    lines.push(`clean ${describe(distillabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(distillabilityRatio({ name: "main", op: "configure", distillabilityfigures: [930, 1000, 670] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DistillabilityRatioSpec, DistillabilityRatioResult>("distillabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DistillabilityRatioSpec, DistillabilityRatioResult>("distillabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-distillabilityfigures", () =>
      trap<DistillabilityRatioSpec, DistillabilityRatioResult>("distillabilityRatio", { name: "other", op: "configure", distillabilityfigures: [] })));
    lines.push(`clean ${describe(distillabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(distillabilityRatio({ name: "main", op: "configure", distillabilityfigures: [930, 1000, 670] })));
    const g = gate({ question: "finish distillability-ratio?" });
    const status = distillabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
