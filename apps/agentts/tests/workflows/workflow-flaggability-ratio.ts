// flaggability-ratio trap test workflow (sequence 2026-12-25bl slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  flaggabilityRatio,
  type FlaggabilityRatioResult,
  type FlaggabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FlaggabilityRatioInput { mode: string; label: string }
export interface FlaggabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FlaggabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FlaggabilityRatioInput,
): FlaggabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(flaggabilityRatio({ name: "main", op: "configure", flaggabilityfigures: [480, 1000, 220] })));
    lines.push(describe(flaggabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(flaggabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(flaggabilityRatio({ name: "main", op: "configure", flaggabilityfigures: [480, 1000, 220] })));
    lines.push(attempt("bad-op", () => flaggabilityRatio({ name: "main", op: "peek" } as unknown as FlaggabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => flaggabilityRatio({ name: "main", op: "configure", flaggabilityfigures: [480, 1000, 220] })));
    lines.push(attempt("query-before-configure", () => flaggabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-flaggabilityfigures", () => flaggabilityRatio({ name: "other", op: "configure", flaggabilityfigures: [] } as unknown as FlaggabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => flaggabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FlaggabilityRatioSpec)));
    lines.push(attempt("flaggabilityfigures-on-query", () => flaggabilityRatio({ name: "main", op: "query", flaggabilityfigures: [480, 1000, 220], probe: 1 } as unknown as FlaggabilityRatioSpec)));
    lines.push(attempt("secret-name", () => flaggabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => flaggabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FlaggabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => flaggabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FlaggabilityRatioSpec)));
    lines.push(`clean ${describe(flaggabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(flaggabilityRatio({ name: "main", op: "configure", flaggabilityfigures: [480, 1000, 220] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FlaggabilityRatioSpec, FlaggabilityRatioResult>("flaggabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FlaggabilityRatioSpec, FlaggabilityRatioResult>("flaggabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-flaggabilityfigures", () =>
      trap<FlaggabilityRatioSpec, FlaggabilityRatioResult>("flaggabilityRatio", { name: "other", op: "configure", flaggabilityfigures: [] })));
    lines.push(`clean ${describe(flaggabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(flaggabilityRatio({ name: "main", op: "configure", flaggabilityfigures: [480, 1000, 220] })));
    const g = gate({ question: "finish flaggability-ratio?" });
    const status = flaggabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
