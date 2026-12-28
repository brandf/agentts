// brineability-ratio trap test workflow (sequence 2026-12-25dg slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  brineabilityRatio,
  type BrineabilityRatioResult,
  type BrineabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BrineabilityRatioInput { mode: string; label: string }
export interface BrineabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BrineabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BrineabilityRatioInput,
): BrineabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(brineabilityRatio({ name: "main", op: "configure", brineabilityfigures: [620, 1000, 300] })));
    lines.push(describe(brineabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(brineabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(brineabilityRatio({ name: "main", op: "configure", brineabilityfigures: [620, 1000, 300] })));
    lines.push(attempt("bad-op", () => brineabilityRatio({ name: "main", op: "peek" } as unknown as BrineabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => brineabilityRatio({ name: "main", op: "configure", brineabilityfigures: [620, 1000, 300] })));
    lines.push(attempt("query-before-configure", () => brineabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-brineabilityfigures", () => brineabilityRatio({ name: "other", op: "configure", brineabilityfigures: [] } as unknown as BrineabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => brineabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BrineabilityRatioSpec)));
    lines.push(attempt("brineabilityfigures-on-query", () => brineabilityRatio({ name: "main", op: "query", brineabilityfigures: [620, 1000, 300], probe: 1 } as unknown as BrineabilityRatioSpec)));
    lines.push(attempt("secret-name", () => brineabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => brineabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BrineabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => brineabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BrineabilityRatioSpec)));
    lines.push(`clean ${describe(brineabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(brineabilityRatio({ name: "main", op: "configure", brineabilityfigures: [620, 1000, 300] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BrineabilityRatioSpec, BrineabilityRatioResult>("brineabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BrineabilityRatioSpec, BrineabilityRatioResult>("brineabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-brineabilityfigures", () =>
      trap<BrineabilityRatioSpec, BrineabilityRatioResult>("brineabilityRatio", { name: "other", op: "configure", brineabilityfigures: [] })));
    lines.push(`clean ${describe(brineabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(brineabilityRatio({ name: "main", op: "configure", brineabilityfigures: [620, 1000, 300] })));
    const g = gate({ question: "finish brineability-ratio?" });
    const status = brineabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
