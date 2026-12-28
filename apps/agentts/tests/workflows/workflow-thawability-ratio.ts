// thawability-ratio trap test workflow (sequence 2026-12-25db slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  thawabilityRatio,
  type ThawabilityRatioResult,
  type ThawabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ThawabilityRatioInput { mode: string; label: string }
export interface ThawabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ThawabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ThawabilityRatioInput,
): ThawabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(thawabilityRatio({ name: "main", op: "configure", thawabilityfigures: [690, 1000, 310] })));
    lines.push(describe(thawabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(thawabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(thawabilityRatio({ name: "main", op: "configure", thawabilityfigures: [690, 1000, 310] })));
    lines.push(attempt("bad-op", () => thawabilityRatio({ name: "main", op: "peek" } as unknown as ThawabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => thawabilityRatio({ name: "main", op: "configure", thawabilityfigures: [690, 1000, 310] })));
    lines.push(attempt("query-before-configure", () => thawabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-thawabilityfigures", () => thawabilityRatio({ name: "other", op: "configure", thawabilityfigures: [] } as unknown as ThawabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => thawabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ThawabilityRatioSpec)));
    lines.push(attempt("thawabilityfigures-on-query", () => thawabilityRatio({ name: "main", op: "query", thawabilityfigures: [690, 1000, 310], probe: 1 } as unknown as ThawabilityRatioSpec)));
    lines.push(attempt("secret-name", () => thawabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => thawabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ThawabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => thawabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ThawabilityRatioSpec)));
    lines.push(`clean ${describe(thawabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(thawabilityRatio({ name: "main", op: "configure", thawabilityfigures: [690, 1000, 310] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ThawabilityRatioSpec, ThawabilityRatioResult>("thawabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ThawabilityRatioSpec, ThawabilityRatioResult>("thawabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-thawabilityfigures", () =>
      trap<ThawabilityRatioSpec, ThawabilityRatioResult>("thawabilityRatio", { name: "other", op: "configure", thawabilityfigures: [] })));
    lines.push(`clean ${describe(thawabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(thawabilityRatio({ name: "main", op: "configure", thawabilityfigures: [690, 1000, 310] })));
    const g = gate({ question: "finish thawability-ratio?" });
    const status = thawabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
