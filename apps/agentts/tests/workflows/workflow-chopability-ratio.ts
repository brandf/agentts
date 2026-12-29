// chopability-ratio trap test workflow (sequence 2026-12-25dj slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  chopabilityRatio,
  type ChopabilityRatioResult,
  type ChopabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ChopabilityRatioInput { mode: string; label: string }
export interface ChopabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ChopabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ChopabilityRatioInput,
): ChopabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(chopabilityRatio({ name: "main", op: "configure", chopabilityfigures: [840, 1000, 570] })));
    lines.push(describe(chopabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(chopabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(chopabilityRatio({ name: "main", op: "configure", chopabilityfigures: [840, 1000, 570] })));
    lines.push(attempt("bad-op", () => chopabilityRatio({ name: "main", op: "peek" } as unknown as ChopabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => chopabilityRatio({ name: "main", op: "configure", chopabilityfigures: [840, 1000, 570] })));
    lines.push(attempt("query-before-configure", () => chopabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-chopabilityfigures", () => chopabilityRatio({ name: "other", op: "configure", chopabilityfigures: [] } as unknown as ChopabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => chopabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ChopabilityRatioSpec)));
    lines.push(attempt("chopabilityfigures-on-query", () => chopabilityRatio({ name: "main", op: "query", chopabilityfigures: [840, 1000, 570], probe: 1 } as unknown as ChopabilityRatioSpec)));
    lines.push(attempt("secret-name", () => chopabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => chopabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ChopabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => chopabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ChopabilityRatioSpec)));
    lines.push(`clean ${describe(chopabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(chopabilityRatio({ name: "main", op: "configure", chopabilityfigures: [840, 1000, 570] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ChopabilityRatioSpec, ChopabilityRatioResult>("chopabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ChopabilityRatioSpec, ChopabilityRatioResult>("chopabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-chopabilityfigures", () =>
      trap<ChopabilityRatioSpec, ChopabilityRatioResult>("chopabilityRatio", { name: "other", op: "configure", chopabilityfigures: [] })));
    lines.push(`clean ${describe(chopabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(chopabilityRatio({ name: "main", op: "configure", chopabilityfigures: [840, 1000, 570] })));
    const g = gate({ question: "finish chopability-ratio?" });
    const status = chopabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
