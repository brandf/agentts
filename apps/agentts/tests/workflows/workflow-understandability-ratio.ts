// understandability-ratio trap test workflow (sequence 2026-12-25bd slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  understandabilityRatio,
  type UnderstandabilityRatioResult,
  type UnderstandabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UnderstandabilityRatioInput { mode: string; label: string }
export interface UnderstandabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UnderstandabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: UnderstandabilityRatioInput,
): UnderstandabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(understandabilityRatio({ name: "main", op: "configure", understandabilityfigures: [840, 1000, 690] })));
    lines.push(describe(understandabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(understandabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(understandabilityRatio({ name: "main", op: "configure", understandabilityfigures: [840, 1000, 690] })));
    lines.push(attempt("bad-op", () => understandabilityRatio({ name: "main", op: "peek" } as unknown as UnderstandabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => understandabilityRatio({ name: "main", op: "configure", understandabilityfigures: [840, 1000, 690] })));
    lines.push(attempt("query-before-configure", () => understandabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-understandabilityfigures", () => understandabilityRatio({ name: "other", op: "configure", understandabilityfigures: [] } as unknown as UnderstandabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => understandabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as UnderstandabilityRatioSpec)));
    lines.push(attempt("understandabilityfigures-on-query", () => understandabilityRatio({ name: "main", op: "query", understandabilityfigures: [840, 1000, 690], probe: 1 } as unknown as UnderstandabilityRatioSpec)));
    lines.push(attempt("secret-name", () => understandabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => understandabilityRatio({ name: "main", op: "status", password: "x" } as unknown as UnderstandabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => understandabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as UnderstandabilityRatioSpec)));
    lines.push(`clean ${describe(understandabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(understandabilityRatio({ name: "main", op: "configure", understandabilityfigures: [840, 1000, 690] })));
    lines.push(attempt("direct-garbage", () =>
      trap<UnderstandabilityRatioSpec, UnderstandabilityRatioResult>("understandabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UnderstandabilityRatioSpec, UnderstandabilityRatioResult>("understandabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-understandabilityfigures", () =>
      trap<UnderstandabilityRatioSpec, UnderstandabilityRatioResult>("understandabilityRatio", { name: "other", op: "configure", understandabilityfigures: [] })));
    lines.push(`clean ${describe(understandabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(understandabilityRatio({ name: "main", op: "configure", understandabilityfigures: [840, 1000, 690] })));
    const g = gate({ question: "finish understandability-ratio?" });
    const status = understandabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
