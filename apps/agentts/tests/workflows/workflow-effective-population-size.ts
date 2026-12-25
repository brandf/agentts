// effective-population-size trap test workflow (sequence 2026-12-25v slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  effectivePopulationSize,
  type EffectivePopulationSizeResult,
  type EffectivePopulationSizeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EffectivePopulationSizeInput { mode: string; label: string }
export interface EffectivePopulationSizeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EffectivePopulationSizeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EffectivePopulationSizeInput,
): EffectivePopulationSizeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(effectivePopulationSize({ name: "main", op: "configure", breeders: [30, 70] })));
    lines.push(describe(effectivePopulationSize({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(effectivePopulationSize({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(effectivePopulationSize({ name: "main", op: "configure", breeders: [30, 70] })));
    lines.push(attempt("bad-op", () => effectivePopulationSize({ name: "main", op: "peek" } as unknown as EffectivePopulationSizeSpec)));
    lines.push(attempt("reconfigure", () => effectivePopulationSize({ name: "main", op: "configure", breeders: [30, 70] })));
    lines.push(attempt("query-before-configure", () => effectivePopulationSize({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-breeders", () => effectivePopulationSize({ name: "other", op: "configure", breeders: [] } as unknown as EffectivePopulationSizeSpec)));
    lines.push(attempt("bad-probe", () => effectivePopulationSize({ name: "main", op: "query", probe: 0 } as unknown as EffectivePopulationSizeSpec)));
    lines.push(attempt("breeders-on-query", () => effectivePopulationSize({ name: "main", op: "query", breeders: [30, 70], probe: 1 } as unknown as EffectivePopulationSizeSpec)));
    lines.push(attempt("secret-name", () => effectivePopulationSize({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => effectivePopulationSize({ name: "main", op: "status", password: "x" } as unknown as EffectivePopulationSizeSpec)));
    lines.push(attempt("unknown-field", () => effectivePopulationSize({ name: "main", op: "status", retries: 3 } as unknown as EffectivePopulationSizeSpec)));
    lines.push(`clean ${describe(effectivePopulationSize({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(effectivePopulationSize({ name: "main", op: "configure", breeders: [30, 70] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EffectivePopulationSizeSpec, EffectivePopulationSizeResult>("effectivePopulationSize", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EffectivePopulationSizeSpec, EffectivePopulationSizeResult>("effectivePopulationSize", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-breeders", () =>
      trap<EffectivePopulationSizeSpec, EffectivePopulationSizeResult>("effectivePopulationSize", { name: "other", op: "configure", breeders: [] })));
    lines.push(`clean ${describe(effectivePopulationSize({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(effectivePopulationSize({ name: "main", op: "configure", breeders: [30, 70] })));
    const g = gate({ question: "finish effective-population-size?" });
    const status = effectivePopulationSize({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
