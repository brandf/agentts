// nonperforming-loan-ratio trap test workflow (sequence 2026-12-25am slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  nonperformingLoanRatio,
  type NonperformingLoanRatioResult,
  type NonperformingLoanRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface NonperformingLoanRatioInput { mode: string; label: string }
export interface NonperformingLoanRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: NonperformingLoanRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: NonperformingLoanRatioInput,
): NonperformingLoanRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(nonperformingLoanRatio({ name: "main", op: "configure", nplfigures: [40, 1000, 10] })));
    lines.push(describe(nonperformingLoanRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(nonperformingLoanRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(nonperformingLoanRatio({ name: "main", op: "configure", nplfigures: [40, 1000, 10] })));
    lines.push(attempt("bad-op", () => nonperformingLoanRatio({ name: "main", op: "peek" } as unknown as NonperformingLoanRatioSpec)));
    lines.push(attempt("reconfigure", () => nonperformingLoanRatio({ name: "main", op: "configure", nplfigures: [40, 1000, 10] })));
    lines.push(attempt("query-before-configure", () => nonperformingLoanRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-nplfigures", () => nonperformingLoanRatio({ name: "other", op: "configure", nplfigures: [] } as unknown as NonperformingLoanRatioSpec)));
    lines.push(attempt("bad-probe", () => nonperformingLoanRatio({ name: "main", op: "query", probe: 0 } as unknown as NonperformingLoanRatioSpec)));
    lines.push(attempt("nplfigures-on-query", () => nonperformingLoanRatio({ name: "main", op: "query", nplfigures: [40, 1000, 10], probe: 1 } as unknown as NonperformingLoanRatioSpec)));
    lines.push(attempt("secret-name", () => nonperformingLoanRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => nonperformingLoanRatio({ name: "main", op: "status", password: "x" } as unknown as NonperformingLoanRatioSpec)));
    lines.push(attempt("unknown-field", () => nonperformingLoanRatio({ name: "main", op: "status", retries: 3 } as unknown as NonperformingLoanRatioSpec)));
    lines.push(`clean ${describe(nonperformingLoanRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(nonperformingLoanRatio({ name: "main", op: "configure", nplfigures: [40, 1000, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<NonperformingLoanRatioSpec, NonperformingLoanRatioResult>("nonperformingLoanRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<NonperformingLoanRatioSpec, NonperformingLoanRatioResult>("nonperformingLoanRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-nplfigures", () =>
      trap<NonperformingLoanRatioSpec, NonperformingLoanRatioResult>("nonperformingLoanRatio", { name: "other", op: "configure", nplfigures: [] })));
    lines.push(`clean ${describe(nonperformingLoanRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(nonperformingLoanRatio({ name: "main", op: "configure", nplfigures: [40, 1000, 10] })));
    const g = gate({ question: "finish nonperforming-loan-ratio?" });
    const status = nonperformingLoanRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
