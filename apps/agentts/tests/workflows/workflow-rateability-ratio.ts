// rateability-ratio trap test workflow (sequence 2026-12-25bl slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rateabilityRatio,
  type RateabilityRatioResult,
  type RateabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RateabilityRatioInput { mode: string; label: string }
export interface RateabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RateabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RateabilityRatioInput,
): RateabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rateabilityRatio({ name: "main", op: "configure", rateabilityfigures: [590, 1000, 360] })));
    lines.push(describe(rateabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(rateabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rateabilityRatio({ name: "main", op: "configure", rateabilityfigures: [590, 1000, 360] })));
    lines.push(attempt("bad-op", () => rateabilityRatio({ name: "main", op: "peek" } as unknown as RateabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => rateabilityRatio({ name: "main", op: "configure", rateabilityfigures: [590, 1000, 360] })));
    lines.push(attempt("query-before-configure", () => rateabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-rateabilityfigures", () => rateabilityRatio({ name: "other", op: "configure", rateabilityfigures: [] } as unknown as RateabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => rateabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RateabilityRatioSpec)));
    lines.push(attempt("rateabilityfigures-on-query", () => rateabilityRatio({ name: "main", op: "query", rateabilityfigures: [590, 1000, 360], probe: 1 } as unknown as RateabilityRatioSpec)));
    lines.push(attempt("secret-name", () => rateabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rateabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RateabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => rateabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RateabilityRatioSpec)));
    lines.push(`clean ${describe(rateabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rateabilityRatio({ name: "main", op: "configure", rateabilityfigures: [590, 1000, 360] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RateabilityRatioSpec, RateabilityRatioResult>("rateabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RateabilityRatioSpec, RateabilityRatioResult>("rateabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-rateabilityfigures", () =>
      trap<RateabilityRatioSpec, RateabilityRatioResult>("rateabilityRatio", { name: "other", op: "configure", rateabilityfigures: [] })));
    lines.push(`clean ${describe(rateabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rateabilityRatio({ name: "main", op: "configure", rateabilityfigures: [590, 1000, 360] })));
    const g = gate({ question: "finish rateability-ratio?" });
    const status = rateabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
