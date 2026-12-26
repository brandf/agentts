// browsability-ratio trap test workflow (sequence 2026-12-25bi slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  browsabilityRatio,
  type BrowsabilityRatioResult,
  type BrowsabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BrowsabilityRatioInput { mode: string; label: string }
export interface BrowsabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BrowsabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BrowsabilityRatioInput,
): BrowsabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(browsabilityRatio({ name: "main", op: "configure", browsabilityfigures: [780, 1000, 560] })));
    lines.push(describe(browsabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(browsabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(browsabilityRatio({ name: "main", op: "configure", browsabilityfigures: [780, 1000, 560] })));
    lines.push(attempt("bad-op", () => browsabilityRatio({ name: "main", op: "peek" } as unknown as BrowsabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => browsabilityRatio({ name: "main", op: "configure", browsabilityfigures: [780, 1000, 560] })));
    lines.push(attempt("query-before-configure", () => browsabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-browsabilityfigures", () => browsabilityRatio({ name: "other", op: "configure", browsabilityfigures: [] } as unknown as BrowsabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => browsabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BrowsabilityRatioSpec)));
    lines.push(attempt("browsabilityfigures-on-query", () => browsabilityRatio({ name: "main", op: "query", browsabilityfigures: [780, 1000, 560], probe: 1 } as unknown as BrowsabilityRatioSpec)));
    lines.push(attempt("secret-name", () => browsabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => browsabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BrowsabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => browsabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BrowsabilityRatioSpec)));
    lines.push(`clean ${describe(browsabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(browsabilityRatio({ name: "main", op: "configure", browsabilityfigures: [780, 1000, 560] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BrowsabilityRatioSpec, BrowsabilityRatioResult>("browsabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BrowsabilityRatioSpec, BrowsabilityRatioResult>("browsabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-browsabilityfigures", () =>
      trap<BrowsabilityRatioSpec, BrowsabilityRatioResult>("browsabilityRatio", { name: "other", op: "configure", browsabilityfigures: [] })));
    lines.push(`clean ${describe(browsabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(browsabilityRatio({ name: "main", op: "configure", browsabilityfigures: [780, 1000, 560] })));
    const g = gate({ question: "finish browsability-ratio?" });
    const status = browsabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
