// stirrability-ratio trap test workflow (sequence 2026-12-25dj slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  stirrabilityRatio,
  type StirrabilityRatioResult,
  type StirrabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface StirrabilityRatioInput { mode: string; label: string }
export interface StirrabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: StirrabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: StirrabilityRatioInput,
): StirrabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(stirrabilityRatio({ name: "main", op: "configure", stirrabilityfigures: [890, 1000, 620] })));
    lines.push(describe(stirrabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(stirrabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(stirrabilityRatio({ name: "main", op: "configure", stirrabilityfigures: [890, 1000, 620] })));
    lines.push(attempt("bad-op", () => stirrabilityRatio({ name: "main", op: "peek" } as unknown as StirrabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => stirrabilityRatio({ name: "main", op: "configure", stirrabilityfigures: [890, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => stirrabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-stirrabilityfigures", () => stirrabilityRatio({ name: "other", op: "configure", stirrabilityfigures: [] } as unknown as StirrabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => stirrabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as StirrabilityRatioSpec)));
    lines.push(attempt("stirrabilityfigures-on-query", () => stirrabilityRatio({ name: "main", op: "query", stirrabilityfigures: [890, 1000, 620], probe: 1 } as unknown as StirrabilityRatioSpec)));
    lines.push(attempt("secret-name", () => stirrabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => stirrabilityRatio({ name: "main", op: "status", password: "x" } as unknown as StirrabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => stirrabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as StirrabilityRatioSpec)));
    lines.push(`clean ${describe(stirrabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(stirrabilityRatio({ name: "main", op: "configure", stirrabilityfigures: [890, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<StirrabilityRatioSpec, StirrabilityRatioResult>("stirrabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<StirrabilityRatioSpec, StirrabilityRatioResult>("stirrabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-stirrabilityfigures", () =>
      trap<StirrabilityRatioSpec, StirrabilityRatioResult>("stirrabilityRatio", { name: "other", op: "configure", stirrabilityfigures: [] })));
    lines.push(`clean ${describe(stirrabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(stirrabilityRatio({ name: "main", op: "configure", stirrabilityfigures: [890, 1000, 620] })));
    const g = gate({ question: "finish stirrability-ratio?" });
    const status = stirrabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
