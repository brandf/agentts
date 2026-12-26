// compatibility-ratio trap test workflow (sequence 2026-12-25bc slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  compatibilityRatio,
  type CompatibilityRatioResult,
  type CompatibilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CompatibilityRatioInput { mode: string; label: string }
export interface CompatibilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CompatibilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CompatibilityRatioInput,
): CompatibilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(compatibilityRatio({ name: "main", op: "configure", compatibilityfigures: [930, 1000, 850] })));
    lines.push(describe(compatibilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(compatibilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(compatibilityRatio({ name: "main", op: "configure", compatibilityfigures: [930, 1000, 850] })));
    lines.push(attempt("bad-op", () => compatibilityRatio({ name: "main", op: "peek" } as unknown as CompatibilityRatioSpec)));
    lines.push(attempt("reconfigure", () => compatibilityRatio({ name: "main", op: "configure", compatibilityfigures: [930, 1000, 850] })));
    lines.push(attempt("query-before-configure", () => compatibilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-compatibilityfigures", () => compatibilityRatio({ name: "other", op: "configure", compatibilityfigures: [] } as unknown as CompatibilityRatioSpec)));
    lines.push(attempt("bad-probe", () => compatibilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CompatibilityRatioSpec)));
    lines.push(attempt("compatibilityfigures-on-query", () => compatibilityRatio({ name: "main", op: "query", compatibilityfigures: [930, 1000, 850], probe: 1 } as unknown as CompatibilityRatioSpec)));
    lines.push(attempt("secret-name", () => compatibilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => compatibilityRatio({ name: "main", op: "status", password: "x" } as unknown as CompatibilityRatioSpec)));
    lines.push(attempt("unknown-field", () => compatibilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CompatibilityRatioSpec)));
    lines.push(`clean ${describe(compatibilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(compatibilityRatio({ name: "main", op: "configure", compatibilityfigures: [930, 1000, 850] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CompatibilityRatioSpec, CompatibilityRatioResult>("compatibilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CompatibilityRatioSpec, CompatibilityRatioResult>("compatibilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-compatibilityfigures", () =>
      trap<CompatibilityRatioSpec, CompatibilityRatioResult>("compatibilityRatio", { name: "other", op: "configure", compatibilityfigures: [] })));
    lines.push(`clean ${describe(compatibilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(compatibilityRatio({ name: "main", op: "configure", compatibilityfigures: [930, 1000, 850] })));
    const g = gate({ question: "finish compatibility-ratio?" });
    const status = compatibilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
