// detectability-ratio trap test workflow (sequence 2026-12-25cp slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  detectabilityRatio,
  type DetectabilityRatioResult,
  type DetectabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DetectabilityRatioInput { mode: string; label: string }
export interface DetectabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DetectabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DetectabilityRatioInput,
): DetectabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(detectabilityRatio({ name: "main", op: "configure", detectabilityfigures: [890, 1000, 620] })));
    lines.push(describe(detectabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(detectabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(detectabilityRatio({ name: "main", op: "configure", detectabilityfigures: [890, 1000, 620] })));
    lines.push(attempt("bad-op", () => detectabilityRatio({ name: "main", op: "peek" } as unknown as DetectabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => detectabilityRatio({ name: "main", op: "configure", detectabilityfigures: [890, 1000, 620] })));
    lines.push(attempt("query-before-configure", () => detectabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-detectabilityfigures", () => detectabilityRatio({ name: "other", op: "configure", detectabilityfigures: [] } as unknown as DetectabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => detectabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as DetectabilityRatioSpec)));
    lines.push(attempt("detectabilityfigures-on-query", () => detectabilityRatio({ name: "main", op: "query", detectabilityfigures: [890, 1000, 620], probe: 1 } as unknown as DetectabilityRatioSpec)));
    lines.push(attempt("secret-name", () => detectabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => detectabilityRatio({ name: "main", op: "status", password: "x" } as unknown as DetectabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => detectabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as DetectabilityRatioSpec)));
    lines.push(`clean ${describe(detectabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(detectabilityRatio({ name: "main", op: "configure", detectabilityfigures: [890, 1000, 620] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DetectabilityRatioSpec, DetectabilityRatioResult>("detectabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DetectabilityRatioSpec, DetectabilityRatioResult>("detectabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-detectabilityfigures", () =>
      trap<DetectabilityRatioSpec, DetectabilityRatioResult>("detectabilityRatio", { name: "other", op: "configure", detectabilityfigures: [] })));
    lines.push(`clean ${describe(detectabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(detectabilityRatio({ name: "main", op: "configure", detectabilityfigures: [890, 1000, 620] })));
    const g = gate({ question: "finish detectability-ratio?" });
    const status = detectabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
