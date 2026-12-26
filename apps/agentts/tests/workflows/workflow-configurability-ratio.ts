// configurability-ratio trap test workflow (sequence 2026-12-25ba slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  configurabilityRatio,
  type ConfigurabilityRatioResult,
  type ConfigurabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ConfigurabilityRatioInput { mode: string; label: string }
export interface ConfigurabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ConfigurabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ConfigurabilityRatioInput,
): ConfigurabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(configurabilityRatio({ name: "main", op: "configure", configurabilityfigures: [830, 1000, 710] })));
    lines.push(describe(configurabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(configurabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(configurabilityRatio({ name: "main", op: "configure", configurabilityfigures: [830, 1000, 710] })));
    lines.push(attempt("bad-op", () => configurabilityRatio({ name: "main", op: "peek" } as unknown as ConfigurabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => configurabilityRatio({ name: "main", op: "configure", configurabilityfigures: [830, 1000, 710] })));
    lines.push(attempt("query-before-configure", () => configurabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-configurabilityfigures", () => configurabilityRatio({ name: "other", op: "configure", configurabilityfigures: [] } as unknown as ConfigurabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => configurabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ConfigurabilityRatioSpec)));
    lines.push(attempt("configurabilityfigures-on-query", () => configurabilityRatio({ name: "main", op: "query", configurabilityfigures: [830, 1000, 710], probe: 1 } as unknown as ConfigurabilityRatioSpec)));
    lines.push(attempt("secret-name", () => configurabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => configurabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ConfigurabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => configurabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ConfigurabilityRatioSpec)));
    lines.push(`clean ${describe(configurabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(configurabilityRatio({ name: "main", op: "configure", configurabilityfigures: [830, 1000, 710] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ConfigurabilityRatioSpec, ConfigurabilityRatioResult>("configurabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ConfigurabilityRatioSpec, ConfigurabilityRatioResult>("configurabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-configurabilityfigures", () =>
      trap<ConfigurabilityRatioSpec, ConfigurabilityRatioResult>("configurabilityRatio", { name: "other", op: "configure", configurabilityfigures: [] })));
    lines.push(`clean ${describe(configurabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(configurabilityRatio({ name: "main", op: "configure", configurabilityfigures: [830, 1000, 710] })));
    const g = gate({ question: "finish configurability-ratio?" });
    const status = configurabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
