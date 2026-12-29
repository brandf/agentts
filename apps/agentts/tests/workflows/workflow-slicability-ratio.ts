// slicability-ratio trap test workflow (sequence 2026-12-25di slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  slicabilityRatio,
  type SlicabilityRatioResult,
  type SlicabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SlicabilityRatioInput { mode: string; label: string }
export interface SlicabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SlicabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SlicabilityRatioInput,
): SlicabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(slicabilityRatio({ name: "main", op: "configure", slicabilityfigures: [890, 1000, 610] })));
    lines.push(describe(slicabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(slicabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(slicabilityRatio({ name: "main", op: "configure", slicabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("bad-op", () => slicabilityRatio({ name: "main", op: "peek" } as unknown as SlicabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => slicabilityRatio({ name: "main", op: "configure", slicabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("query-before-configure", () => slicabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-slicabilityfigures", () => slicabilityRatio({ name: "other", op: "configure", slicabilityfigures: [] } as unknown as SlicabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => slicabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as SlicabilityRatioSpec)));
    lines.push(attempt("slicabilityfigures-on-query", () => slicabilityRatio({ name: "main", op: "query", slicabilityfigures: [890, 1000, 610], probe: 1 } as unknown as SlicabilityRatioSpec)));
    lines.push(attempt("secret-name", () => slicabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => slicabilityRatio({ name: "main", op: "status", password: "x" } as unknown as SlicabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => slicabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as SlicabilityRatioSpec)));
    lines.push(`clean ${describe(slicabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(slicabilityRatio({ name: "main", op: "configure", slicabilityfigures: [890, 1000, 610] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SlicabilityRatioSpec, SlicabilityRatioResult>("slicabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SlicabilityRatioSpec, SlicabilityRatioResult>("slicabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-slicabilityfigures", () =>
      trap<SlicabilityRatioSpec, SlicabilityRatioResult>("slicabilityRatio", { name: "other", op: "configure", slicabilityfigures: [] })));
    lines.push(`clean ${describe(slicabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(slicabilityRatio({ name: "main", op: "configure", slicabilityfigures: [890, 1000, 610] })));
    const g = gate({ question: "finish slicability-ratio?" });
    const status = slicabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
