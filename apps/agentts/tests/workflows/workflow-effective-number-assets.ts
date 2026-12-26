// effective-number-assets trap test workflow (sequence 2026-12-25ac slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  effectiveNumberAssets,
  type EffectiveNumberAssetsResult,
  type EffectiveNumberAssetsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface EffectiveNumberAssetsInput { mode: string; label: string }
export interface EffectiveNumberAssetsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: EffectiveNumberAssetsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: EffectiveNumberAssetsInput,
): EffectiveNumberAssetsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(effectiveNumberAssets({ name: "main", op: "configure", weights: [0.5, 0.3, 0.2] })));
    lines.push(describe(effectiveNumberAssets({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(effectiveNumberAssets({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(effectiveNumberAssets({ name: "main", op: "configure", weights: [0.5, 0.3, 0.2] })));
    lines.push(attempt("bad-op", () => effectiveNumberAssets({ name: "main", op: "peek" } as unknown as EffectiveNumberAssetsSpec)));
    lines.push(attempt("reconfigure", () => effectiveNumberAssets({ name: "main", op: "configure", weights: [0.5, 0.3, 0.2] })));
    lines.push(attempt("query-before-configure", () => effectiveNumberAssets({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-weights", () => effectiveNumberAssets({ name: "other", op: "configure", weights: [] } as unknown as EffectiveNumberAssetsSpec)));
    lines.push(attempt("bad-probe", () => effectiveNumberAssets({ name: "main", op: "query", probe: 0 } as unknown as EffectiveNumberAssetsSpec)));
    lines.push(attempt("weights-on-query", () => effectiveNumberAssets({ name: "main", op: "query", weights: [0.5, 0.3, 0.2], probe: 1 } as unknown as EffectiveNumberAssetsSpec)));
    lines.push(attempt("secret-name", () => effectiveNumberAssets({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => effectiveNumberAssets({ name: "main", op: "status", password: "x" } as unknown as EffectiveNumberAssetsSpec)));
    lines.push(attempt("unknown-field", () => effectiveNumberAssets({ name: "main", op: "status", retries: 3 } as unknown as EffectiveNumberAssetsSpec)));
    lines.push(`clean ${describe(effectiveNumberAssets({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(effectiveNumberAssets({ name: "main", op: "configure", weights: [0.5, 0.3, 0.2] })));
    lines.push(attempt("direct-garbage", () =>
      trap<EffectiveNumberAssetsSpec, EffectiveNumberAssetsResult>("effectiveNumberAssets", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<EffectiveNumberAssetsSpec, EffectiveNumberAssetsResult>("effectiveNumberAssets", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-weights", () =>
      trap<EffectiveNumberAssetsSpec, EffectiveNumberAssetsResult>("effectiveNumberAssets", { name: "other", op: "configure", weights: [] })));
    lines.push(`clean ${describe(effectiveNumberAssets({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(effectiveNumberAssets({ name: "main", op: "configure", weights: [0.5, 0.3, 0.2] })));
    const g = gate({ question: "finish effective-number-assets?" });
    const status = effectiveNumberAssets({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
