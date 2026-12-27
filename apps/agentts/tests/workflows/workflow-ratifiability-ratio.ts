// ratifiability-ratio trap test workflow (sequence 2026-12-25cb slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ratifiabilityRatio,
  type RatifiabilityRatioResult,
  type RatifiabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RatifiabilityRatioInput { mode: string; label: string }
export interface RatifiabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RatifiabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RatifiabilityRatioInput,
): RatifiabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ratifiabilityRatio({ name: "main", op: "configure", ratifiabilityfigures: [790, 1000, 510] })));
    lines.push(describe(ratifiabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ratifiabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ratifiabilityRatio({ name: "main", op: "configure", ratifiabilityfigures: [790, 1000, 510] })));
    lines.push(attempt("bad-op", () => ratifiabilityRatio({ name: "main", op: "peek" } as unknown as RatifiabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => ratifiabilityRatio({ name: "main", op: "configure", ratifiabilityfigures: [790, 1000, 510] })));
    lines.push(attempt("query-before-configure", () => ratifiabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-ratifiabilityfigures", () => ratifiabilityRatio({ name: "other", op: "configure", ratifiabilityfigures: [] } as unknown as RatifiabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => ratifiabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RatifiabilityRatioSpec)));
    lines.push(attempt("ratifiabilityfigures-on-query", () => ratifiabilityRatio({ name: "main", op: "query", ratifiabilityfigures: [790, 1000, 510], probe: 1 } as unknown as RatifiabilityRatioSpec)));
    lines.push(attempt("secret-name", () => ratifiabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ratifiabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RatifiabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => ratifiabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RatifiabilityRatioSpec)));
    lines.push(`clean ${describe(ratifiabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ratifiabilityRatio({ name: "main", op: "configure", ratifiabilityfigures: [790, 1000, 510] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RatifiabilityRatioSpec, RatifiabilityRatioResult>("ratifiabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RatifiabilityRatioSpec, RatifiabilityRatioResult>("ratifiabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-ratifiabilityfigures", () =>
      trap<RatifiabilityRatioSpec, RatifiabilityRatioResult>("ratifiabilityRatio", { name: "other", op: "configure", ratifiabilityfigures: [] })));
    lines.push(`clean ${describe(ratifiabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ratifiabilityRatio({ name: "main", op: "configure", ratifiabilityfigures: [790, 1000, 510] })));
    const g = gate({ question: "finish ratifiability-ratio?" });
    const status = ratifiabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
