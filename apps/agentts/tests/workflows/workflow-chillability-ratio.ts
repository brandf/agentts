// chillability-ratio trap test workflow (sequence 2026-12-25db slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chillabilityRatio,
  type ChillabilityRatioResult,
  type ChillabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChillabilityRatioInput { mode: string; label: string }
export interface ChillabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChillabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChillabilityRatioInput,
): ChillabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chillabilityRatio({ name: "main", op: "configure", chillabilityfigures: [660, 1000, 290] })));
    lines.push(describe(chillabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(chillabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chillabilityRatio({ name: "main", op: "configure", chillabilityfigures: [660, 1000, 290] })));
    lines.push(attempt("bad-op", () => chillabilityRatio({ name: "main", op: "peek" } as unknown as ChillabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => chillabilityRatio({ name: "main", op: "configure", chillabilityfigures: [660, 1000, 290] })));
    lines.push(attempt("query-before-configure", () => chillabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-chillabilityfigures", () => chillabilityRatio({ name: "other", op: "configure", chillabilityfigures: [] } as unknown as ChillabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => chillabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ChillabilityRatioSpec)));
    lines.push(attempt("chillabilityfigures-on-query", () => chillabilityRatio({ name: "main", op: "query", chillabilityfigures: [660, 1000, 290], probe: 1 } as unknown as ChillabilityRatioSpec)));
    lines.push(attempt("secret-name", () => chillabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chillabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ChillabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => chillabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ChillabilityRatioSpec)));
    lines.push(`clean ${describe(chillabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chillabilityRatio({ name: "main", op: "configure", chillabilityfigures: [660, 1000, 290] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChillabilityRatioSpec, ChillabilityRatioResult>("chillabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChillabilityRatioSpec, ChillabilityRatioResult>("chillabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-chillabilityfigures", () =>
      trap<ChillabilityRatioSpec, ChillabilityRatioResult>("chillabilityRatio", { name: "other", op: "configure", chillabilityfigures: [] })));
    lines.push(`clean ${describe(chillabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chillabilityRatio({ name: "main", op: "configure", chillabilityfigures: [660, 1000, 290] })));
    const g = gate({ question: "finish chillability-ratio?" });
    const status = chillabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
