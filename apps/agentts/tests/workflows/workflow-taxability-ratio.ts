// taxability-ratio trap test workflow (sequence 2026-12-25cn slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  taxabilityRatio,
  type TaxabilityRatioResult,
  type TaxabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TaxabilityRatioInput { mode: string; label: string }
export interface TaxabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TaxabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TaxabilityRatioInput,
): TaxabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(taxabilityRatio({ name: "main", op: "configure", taxabilityfigures: [840, 1000, 560] })));
    lines.push(describe(taxabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(taxabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(taxabilityRatio({ name: "main", op: "configure", taxabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("bad-op", () => taxabilityRatio({ name: "main", op: "peek" } as unknown as TaxabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => taxabilityRatio({ name: "main", op: "configure", taxabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => taxabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-taxabilityfigures", () => taxabilityRatio({ name: "other", op: "configure", taxabilityfigures: [] } as unknown as TaxabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => taxabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as TaxabilityRatioSpec)));
    lines.push(attempt("taxabilityfigures-on-query", () => taxabilityRatio({ name: "main", op: "query", taxabilityfigures: [840, 1000, 560], probe: 1 } as unknown as TaxabilityRatioSpec)));
    lines.push(attempt("secret-name", () => taxabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => taxabilityRatio({ name: "main", op: "status", password: "x" } as unknown as TaxabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => taxabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as TaxabilityRatioSpec)));
    lines.push(`clean ${describe(taxabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(taxabilityRatio({ name: "main", op: "configure", taxabilityfigures: [840, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TaxabilityRatioSpec, TaxabilityRatioResult>("taxabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TaxabilityRatioSpec, TaxabilityRatioResult>("taxabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-taxabilityfigures", () =>
      trap<TaxabilityRatioSpec, TaxabilityRatioResult>("taxabilityRatio", { name: "other", op: "configure", taxabilityfigures: [] })));
    lines.push(`clean ${describe(taxabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(taxabilityRatio({ name: "main", op: "configure", taxabilityfigures: [840, 1000, 560] })));
    const g = gate({ question: "finish taxability-ratio?" });
    const status = taxabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
