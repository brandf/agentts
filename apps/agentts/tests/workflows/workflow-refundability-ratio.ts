// refundability-ratio trap test workflow (sequence 2026-12-25cj slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  refundabilityRatio,
  type RefundabilityRatioResult,
  type RefundabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RefundabilityRatioInput { mode: string; label: string }
export interface RefundabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RefundabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RefundabilityRatioInput,
): RefundabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(refundabilityRatio({ name: "main", op: "configure", refundabilityfigures: [910, 1000, 670] })));
    lines.push(describe(refundabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(refundabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(refundabilityRatio({ name: "main", op: "configure", refundabilityfigures: [910, 1000, 670] })));
    lines.push(attempt("bad-op", () => refundabilityRatio({ name: "main", op: "peek" } as unknown as RefundabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => refundabilityRatio({ name: "main", op: "configure", refundabilityfigures: [910, 1000, 670] })));
    lines.push(attempt("query-before-configure", () => refundabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-refundabilityfigures", () => refundabilityRatio({ name: "other", op: "configure", refundabilityfigures: [] } as unknown as RefundabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => refundabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as RefundabilityRatioSpec)));
    lines.push(attempt("refundabilityfigures-on-query", () => refundabilityRatio({ name: "main", op: "query", refundabilityfigures: [910, 1000, 670], probe: 1 } as unknown as RefundabilityRatioSpec)));
    lines.push(attempt("secret-name", () => refundabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => refundabilityRatio({ name: "main", op: "status", password: "x" } as unknown as RefundabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => refundabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as RefundabilityRatioSpec)));
    lines.push(`clean ${describe(refundabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(refundabilityRatio({ name: "main", op: "configure", refundabilityfigures: [910, 1000, 670] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RefundabilityRatioSpec, RefundabilityRatioResult>("refundabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RefundabilityRatioSpec, RefundabilityRatioResult>("refundabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-refundabilityfigures", () =>
      trap<RefundabilityRatioSpec, RefundabilityRatioResult>("refundabilityRatio", { name: "other", op: "configure", refundabilityfigures: [] })));
    lines.push(`clean ${describe(refundabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(refundabilityRatio({ name: "main", op: "configure", refundabilityfigures: [910, 1000, 670] })));
    const g = gate({ question: "finish refundability-ratio?" });
    const status = refundabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
