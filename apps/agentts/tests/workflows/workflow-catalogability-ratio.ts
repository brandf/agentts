// catalogability-ratio trap test workflow (sequence 2026-12-25cu slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  catalogabilityRatio,
  type CatalogabilityRatioResult,
  type CatalogabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CatalogabilityRatioInput { mode: string; label: string }
export interface CatalogabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CatalogabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CatalogabilityRatioInput,
): CatalogabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(catalogabilityRatio({ name: "main", op: "configure", catalogabilityfigures: [820, 1000, 510] })));
    lines.push(describe(catalogabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(catalogabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(catalogabilityRatio({ name: "main", op: "configure", catalogabilityfigures: [820, 1000, 510] })));
    lines.push(attempt("bad-op", () => catalogabilityRatio({ name: "main", op: "peek" } as unknown as CatalogabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => catalogabilityRatio({ name: "main", op: "configure", catalogabilityfigures: [820, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => catalogabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-catalogabilityfigures", () => catalogabilityRatio({ name: "other", op: "configure", catalogabilityfigures: [] } as unknown as CatalogabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => catalogabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CatalogabilityRatioSpec)));
    lines.push(attempt("catalogabilityfigures-on-query", () => catalogabilityRatio({ name: "main", op: "query", catalogabilityfigures: [820, 1000, 510], probe: 1 } as unknown as CatalogabilityRatioSpec)));
    lines.push(attempt("secret-name", () => catalogabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => catalogabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CatalogabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => catalogabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CatalogabilityRatioSpec)));
    lines.push(`clean ${describe(catalogabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(catalogabilityRatio({ name: "main", op: "configure", catalogabilityfigures: [820, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CatalogabilityRatioSpec, CatalogabilityRatioResult>("catalogabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CatalogabilityRatioSpec, CatalogabilityRatioResult>("catalogabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-catalogabilityfigures", () =>
      trap<CatalogabilityRatioSpec, CatalogabilityRatioResult>("catalogabilityRatio", { name: "other", op: "configure", catalogabilityfigures: [] })));
    lines.push(`clean ${describe(catalogabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(catalogabilityRatio({ name: "main", op: "configure", catalogabilityfigures: [820, 1000, 510] })));
    const g = gate({ question: "finish catalogability-ratio?" });
    const status = catalogabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
