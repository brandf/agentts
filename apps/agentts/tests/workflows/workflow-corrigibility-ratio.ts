// corrigibility-ratio trap test workflow (sequence 2026-12-25bz slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  corrigibilityRatio,
  type CorrigibilityRatioResult,
  type CorrigibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CorrigibilityRatioInput { mode: string; label: string }
export interface CorrigibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CorrigibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CorrigibilityRatioInput,
): CorrigibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(corrigibilityRatio({ name: "main", op: "configure", corrigibilityfigures: [820, 1000, 540] })));
    lines.push(describe(corrigibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(corrigibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(corrigibilityRatio({ name: "main", op: "configure", corrigibilityfigures: [820, 1000, 540] })));
    lines.push(attempt("bad-op", () => corrigibilityRatio({ name: "main", op: "peek" } as unknown as CorrigibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => corrigibilityRatio({ name: "main", op: "configure", corrigibilityfigures: [820, 1000, 540] })));
    lines.push(attempt("query-before-configure", () => corrigibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-corrigibilityfigures", () => corrigibilityRatio({ name: "other", op: "configure", corrigibilityfigures: [] } as unknown as CorrigibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => corrigibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CorrigibilityRatioSpec)));
    lines.push(attempt("corrigibilityfigures-on-query", () => corrigibilityRatio({ name: "main", op: "query", corrigibilityfigures: [820, 1000, 540], probe: 1 } as unknown as CorrigibilityRatioSpec)));
    lines.push(attempt("secret-name", () => corrigibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => corrigibilityRatio({ name: "main", op: "status", password: "x" } as unknown as CorrigibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => corrigibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CorrigibilityRatioSpec)));
    lines.push(`clean ${describe(corrigibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(corrigibilityRatio({ name: "main", op: "configure", corrigibilityfigures: [820, 1000, 540] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CorrigibilityRatioSpec, CorrigibilityRatioResult>("corrigibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CorrigibilityRatioSpec, CorrigibilityRatioResult>("corrigibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-corrigibilityfigures", () =>
      trap<CorrigibilityRatioSpec, CorrigibilityRatioResult>("corrigibilityRatio", { name: "other", op: "configure", corrigibilityfigures: [] })));
    lines.push(`clean ${describe(corrigibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(corrigibilityRatio({ name: "main", op: "configure", corrigibilityfigures: [820, 1000, 540] })));
    const g = gate({ question: "finish corrigibility-ratio?" });
    const status = corrigibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
