// premium-to-surplus-ratio trap test workflow (sequence 2026-12-25ap slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  premiumToSurplusRatio,
  type PremiumToSurplusRatioResult,
  type PremiumToSurplusRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PremiumToSurplusRatioInput { mode: string; label: string }
export interface PremiumToSurplusRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PremiumToSurplusRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PremiumToSurplusRatioInput,
): PremiumToSurplusRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(premiumToSurplusRatio({ name: "main", op: "configure", premiumsurplusfigures: [800, 1000, 600] })));
    lines.push(describe(premiumToSurplusRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(premiumToSurplusRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(premiumToSurplusRatio({ name: "main", op: "configure", premiumsurplusfigures: [800, 1000, 600] })));
    lines.push(attempt("bad-op", () => premiumToSurplusRatio({ name: "main", op: "peek" } as unknown as PremiumToSurplusRatioSpec)));
    lines.push(attempt("reconfigure", () => premiumToSurplusRatio({ name: "main", op: "configure", premiumsurplusfigures: [800, 1000, 600] })));
    lines.push(attempt("query-before-configure", () => premiumToSurplusRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-premiumsurplusfigures", () => premiumToSurplusRatio({ name: "other", op: "configure", premiumsurplusfigures: [] } as unknown as PremiumToSurplusRatioSpec)));
    lines.push(attempt("bad-probe", () => premiumToSurplusRatio({ name: "main", op: "query", probe: 0 } as unknown as PremiumToSurplusRatioSpec)));
    lines.push(attempt("premiumsurplusfigures-on-query", () => premiumToSurplusRatio({ name: "main", op: "query", premiumsurplusfigures: [800, 1000, 600], probe: 1 } as unknown as PremiumToSurplusRatioSpec)));
    lines.push(attempt("secret-name", () => premiumToSurplusRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => premiumToSurplusRatio({ name: "main", op: "status", password: "x" } as unknown as PremiumToSurplusRatioSpec)));
    lines.push(attempt("unknown-field", () => premiumToSurplusRatio({ name: "main", op: "status", retries: 3 } as unknown as PremiumToSurplusRatioSpec)));
    lines.push(`clean ${describe(premiumToSurplusRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(premiumToSurplusRatio({ name: "main", op: "configure", premiumsurplusfigures: [800, 1000, 600] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PremiumToSurplusRatioSpec, PremiumToSurplusRatioResult>("premiumToSurplusRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PremiumToSurplusRatioSpec, PremiumToSurplusRatioResult>("premiumToSurplusRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-premiumsurplusfigures", () =>
      trap<PremiumToSurplusRatioSpec, PremiumToSurplusRatioResult>("premiumToSurplusRatio", { name: "other", op: "configure", premiumsurplusfigures: [] })));
    lines.push(`clean ${describe(premiumToSurplusRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(premiumToSurplusRatio({ name: "main", op: "configure", premiumsurplusfigures: [800, 1000, 600] })));
    const g = gate({ question: "finish premium-to-surplus-ratio?" });
    const status = premiumToSurplusRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
