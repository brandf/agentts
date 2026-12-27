// flippability-ratio trap test workflow (sequence 2026-12-25bo slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  flippabilityRatio,
  type FlippabilityRatioResult,
  type FlippabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FlippabilityRatioInput { mode: string; label: string }
export interface FlippabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FlippabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FlippabilityRatioInput,
): FlippabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(flippabilityRatio({ name: "main", op: "configure", flippabilityfigures: [480, 1000, 250] })));
    lines.push(describe(flippabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(flippabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(flippabilityRatio({ name: "main", op: "configure", flippabilityfigures: [480, 1000, 250] })));
    lines.push(attempt("bad-op", () => flippabilityRatio({ name: "main", op: "peek" } as unknown as FlippabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => flippabilityRatio({ name: "main", op: "configure", flippabilityfigures: [480, 1000, 250] })));
    lines.push(attempt("query-before-configure", () => flippabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-flippabilityfigures", () => flippabilityRatio({ name: "other", op: "configure", flippabilityfigures: [] } as unknown as FlippabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => flippabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as FlippabilityRatioSpec)));
    lines.push(attempt("flippabilityfigures-on-query", () => flippabilityRatio({ name: "main", op: "query", flippabilityfigures: [480, 1000, 250], probe: 1 } as unknown as FlippabilityRatioSpec)));
    lines.push(attempt("secret-name", () => flippabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => flippabilityRatio({ name: "main", op: "status", password: "x" } as unknown as FlippabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => flippabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as FlippabilityRatioSpec)));
    lines.push(`clean ${describe(flippabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(flippabilityRatio({ name: "main", op: "configure", flippabilityfigures: [480, 1000, 250] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FlippabilityRatioSpec, FlippabilityRatioResult>("flippabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FlippabilityRatioSpec, FlippabilityRatioResult>("flippabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-flippabilityfigures", () =>
      trap<FlippabilityRatioSpec, FlippabilityRatioResult>("flippabilityRatio", { name: "other", op: "configure", flippabilityfigures: [] })));
    lines.push(`clean ${describe(flippabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(flippabilityRatio({ name: "main", op: "configure", flippabilityfigures: [480, 1000, 250] })));
    const g = gate({ question: "finish flippability-ratio?" });
    const status = flippabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
