// ceded-premium-ratio trap test workflow (sequence 2026-12-25ap slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cededPremiumRatio,
  type CededPremiumRatioResult,
  type CededPremiumRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CededPremiumRatioInput { mode: string; label: string }
export interface CededPremiumRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CededPremiumRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CededPremiumRatioInput,
): CededPremiumRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cededPremiumRatio({ name: "main", op: "configure", cededfigures: [250, 1000, 80] })));
    lines.push(describe(cededPremiumRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cededPremiumRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cededPremiumRatio({ name: "main", op: "configure", cededfigures: [250, 1000, 80] })));
    lines.push(attempt("bad-op", () => cededPremiumRatio({ name: "main", op: "peek" } as unknown as CededPremiumRatioSpec)));
    lines.push(attempt("reconfigure", () => cededPremiumRatio({ name: "main", op: "configure", cededfigures: [250, 1000, 80] })));
    lines.push(attempt("query-before-configure", () => cededPremiumRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cededfigures", () => cededPremiumRatio({ name: "other", op: "configure", cededfigures: [] } as unknown as CededPremiumRatioSpec)));
    lines.push(attempt("bad-probe", () => cededPremiumRatio({ name: "main", op: "query", probe: 0 } as unknown as CededPremiumRatioSpec)));
    lines.push(attempt("cededfigures-on-query", () => cededPremiumRatio({ name: "main", op: "query", cededfigures: [250, 1000, 80], probe: 1 } as unknown as CededPremiumRatioSpec)));
    lines.push(attempt("secret-name", () => cededPremiumRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cededPremiumRatio({ name: "main", op: "status", password: "x" } as unknown as CededPremiumRatioSpec)));
    lines.push(attempt("unknown-field", () => cededPremiumRatio({ name: "main", op: "status", retries: 3 } as unknown as CededPremiumRatioSpec)));
    lines.push(`clean ${describe(cededPremiumRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cededPremiumRatio({ name: "main", op: "configure", cededfigures: [250, 1000, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CededPremiumRatioSpec, CededPremiumRatioResult>("cededPremiumRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CededPremiumRatioSpec, CededPremiumRatioResult>("cededPremiumRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cededfigures", () =>
      trap<CededPremiumRatioSpec, CededPremiumRatioResult>("cededPremiumRatio", { name: "other", op: "configure", cededfigures: [] })));
    lines.push(`clean ${describe(cededPremiumRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cededPremiumRatio({ name: "main", op: "configure", cededfigures: [250, 1000, 80] })));
    const g = gate({ question: "finish ceded-premium-ratio?" });
    const status = cededPremiumRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
