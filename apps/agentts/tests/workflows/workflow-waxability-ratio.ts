// waxability-ratio trap test workflow (sequence 2026-12-25dh slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  waxabilityRatio,
  type WaxabilityRatioResult,
  type WaxabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WaxabilityRatioInput { mode: string; label: string }
export interface WaxabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WaxabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WaxabilityRatioInput,
): WaxabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(waxabilityRatio({ name: "main", op: "configure", waxabilityfigures: [690, 1000, 350] })));
    lines.push(describe(waxabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(waxabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(waxabilityRatio({ name: "main", op: "configure", waxabilityfigures: [690, 1000, 350] })));
    lines.push(attempt("bad-op", () => waxabilityRatio({ name: "main", op: "peek" } as unknown as WaxabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => waxabilityRatio({ name: "main", op: "configure", waxabilityfigures: [690, 1000, 350] })));
    lines.push(attempt("query-before-configure", () => waxabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-waxabilityfigures", () => waxabilityRatio({ name: "other", op: "configure", waxabilityfigures: [] } as unknown as WaxabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => waxabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as WaxabilityRatioSpec)));
    lines.push(attempt("waxabilityfigures-on-query", () => waxabilityRatio({ name: "main", op: "query", waxabilityfigures: [690, 1000, 350], probe: 1 } as unknown as WaxabilityRatioSpec)));
    lines.push(attempt("secret-name", () => waxabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => waxabilityRatio({ name: "main", op: "status", password: "x" } as unknown as WaxabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => waxabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as WaxabilityRatioSpec)));
    lines.push(`clean ${describe(waxabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(waxabilityRatio({ name: "main", op: "configure", waxabilityfigures: [690, 1000, 350] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WaxabilityRatioSpec, WaxabilityRatioResult>("waxabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WaxabilityRatioSpec, WaxabilityRatioResult>("waxabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-waxabilityfigures", () =>
      trap<WaxabilityRatioSpec, WaxabilityRatioResult>("waxabilityRatio", { name: "other", op: "configure", waxabilityfigures: [] })));
    lines.push(`clean ${describe(waxabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(waxabilityRatio({ name: "main", op: "configure", waxabilityfigures: [690, 1000, 350] })));
    const g = gate({ question: "finish waxability-ratio?" });
    const status = waxabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
