// brier-score trap test workflow (PM 2026-12-25h slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  brierScore,
  type BrierScoreResult,
  type BrierScoreSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BrierScoreInput { mode: string; label: string }
export interface BrierScoreOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BrierScoreResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BrierScoreInput,
): BrierScoreOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(brierScore({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(describe(brierScore({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(brierScore({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(brierScore({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(attempt("bad-op", () => brierScore({ name: "main", op: "peek" } as unknown as BrierScoreSpec)));
    lines.push(attempt("reconfigure", () => brierScore({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(attempt("query-before-configure", () => brierScore({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-probabilities", () => brierScore({ name: "other", op: "configure", probabilities: [0.9], outcomes: [1, 1, 0, 0, 1] } as unknown as BrierScoreSpec)));
    lines.push(attempt("bad-outcomes", () => brierScore({ name: "other", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1] } as unknown as BrierScoreSpec)));
    lines.push(attempt("bad-probe", () => brierScore({ name: "main", op: "query", probe: 0 } as unknown as BrierScoreSpec)));
    lines.push(attempt("probabilities-on-query", () => brierScore({ name: "main", op: "query", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], probe: 1 } as unknown as BrierScoreSpec)));
    lines.push(attempt("secret-name", () => brierScore({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => brierScore({ name: "main", op: "status", password: "x" } as unknown as BrierScoreSpec)));
    lines.push(attempt("unknown-field", () => brierScore({ name: "main", op: "status", retries: 3 } as unknown as BrierScoreSpec)));
    lines.push(`clean ${describe(brierScore({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(brierScore({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1, 1, 0, 0, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BrierScoreSpec, BrierScoreResult>("brierScore", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BrierScoreSpec, BrierScoreResult>("brierScore", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-outcomes", () =>
      trap<BrierScoreSpec, BrierScoreResult>("brierScore", { name: "other", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1] })));
    lines.push(`clean ${describe(brierScore({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(brierScore({ name: "main", op: "configure", probabilities: [0.9, 0.8, 0.3, 0.1, 0.6], outcomes: [1, 1, 0, 0, 1] })));
    const g = gate({ question: "finish brier-score?" });
    const status = brierScore({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
