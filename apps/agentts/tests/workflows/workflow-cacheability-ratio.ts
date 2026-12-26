// cacheability-ratio trap test workflow (sequence 2026-12-25bg slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cacheabilityRatio,
  type CacheabilityRatioResult,
  type CacheabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CacheabilityRatioInput { mode: string; label: string }
export interface CacheabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CacheabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CacheabilityRatioInput,
): CacheabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cacheabilityRatio({ name: "main", op: "configure", cacheabilityfigures: [910, 1000, 780] })));
    lines.push(describe(cacheabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cacheabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cacheabilityRatio({ name: "main", op: "configure", cacheabilityfigures: [910, 1000, 780] })));
    lines.push(attempt("bad-op", () => cacheabilityRatio({ name: "main", op: "peek" } as unknown as CacheabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => cacheabilityRatio({ name: "main", op: "configure", cacheabilityfigures: [910, 1000, 780] })));
    lines.push(attempt("query-before-configure", () => cacheabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-cacheabilityfigures", () => cacheabilityRatio({ name: "other", op: "configure", cacheabilityfigures: [] } as unknown as CacheabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => cacheabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as CacheabilityRatioSpec)));
    lines.push(attempt("cacheabilityfigures-on-query", () => cacheabilityRatio({ name: "main", op: "query", cacheabilityfigures: [910, 1000, 780], probe: 1 } as unknown as CacheabilityRatioSpec)));
    lines.push(attempt("secret-name", () => cacheabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cacheabilityRatio({ name: "main", op: "status", password: "x" } as unknown as CacheabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => cacheabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as CacheabilityRatioSpec)));
    lines.push(`clean ${describe(cacheabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cacheabilityRatio({ name: "main", op: "configure", cacheabilityfigures: [910, 1000, 780] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CacheabilityRatioSpec, CacheabilityRatioResult>("cacheabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CacheabilityRatioSpec, CacheabilityRatioResult>("cacheabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-cacheabilityfigures", () =>
      trap<CacheabilityRatioSpec, CacheabilityRatioResult>("cacheabilityRatio", { name: "other", op: "configure", cacheabilityfigures: [] })));
    lines.push(`clean ${describe(cacheabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cacheabilityRatio({ name: "main", op: "configure", cacheabilityfigures: [910, 1000, 780] })));
    const g = gate({ question: "finish cacheability-ratio?" });
    const status = cacheabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
