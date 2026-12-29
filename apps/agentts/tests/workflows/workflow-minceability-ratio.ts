// minceability-ratio trap test workflow (sequence 2026-12-25dj slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  minceabilityRatio,
  type MinceabilityRatioResult,
  type MinceabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MinceabilityRatioInput { mode: string; label: string }
export interface MinceabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MinceabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MinceabilityRatioInput,
): MinceabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(minceabilityRatio({ name: "main", op: "configure", minceabilityfigures: [710, 1000, 460] })));
    lines.push(describe(minceabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(minceabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(minceabilityRatio({ name: "main", op: "configure", minceabilityfigures: [710, 1000, 460] })));
    lines.push(attempt("bad-op", () => minceabilityRatio({ name: "main", op: "peek" } as unknown as MinceabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => minceabilityRatio({ name: "main", op: "configure", minceabilityfigures: [710, 1000, 460] })));
    lines.push(attempt("query-before-configure", () => minceabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-minceabilityfigures", () => minceabilityRatio({ name: "other", op: "configure", minceabilityfigures: [] } as unknown as MinceabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => minceabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as MinceabilityRatioSpec)));
    lines.push(attempt("minceabilityfigures-on-query", () => minceabilityRatio({ name: "main", op: "query", minceabilityfigures: [710, 1000, 460], probe: 1 } as unknown as MinceabilityRatioSpec)));
    lines.push(attempt("secret-name", () => minceabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => minceabilityRatio({ name: "main", op: "status", password: "x" } as unknown as MinceabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => minceabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as MinceabilityRatioSpec)));
    lines.push(`clean ${describe(minceabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(minceabilityRatio({ name: "main", op: "configure", minceabilityfigures: [710, 1000, 460] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MinceabilityRatioSpec, MinceabilityRatioResult>("minceabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MinceabilityRatioSpec, MinceabilityRatioResult>("minceabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-minceabilityfigures", () =>
      trap<MinceabilityRatioSpec, MinceabilityRatioResult>("minceabilityRatio", { name: "other", op: "configure", minceabilityfigures: [] })));
    lines.push(`clean ${describe(minceabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(minceabilityRatio({ name: "main", op: "configure", minceabilityfigures: [710, 1000, 460] })));
    const g = gate({ question: "finish minceability-ratio?" });
    const status = minceabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
