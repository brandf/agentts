// reimbursability-ratio trap test workflow (sequence 2026-12-25ck slice 6).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  reimbursabilityRatio,
  type ReimbursabilityRatioResult,
  type ReimbursabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ReimbursabilityRatioInput { mode: string; label: string }
export interface ReimbursabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ReimbursabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ReimbursabilityRatioInput,
): ReimbursabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(reimbursabilityRatio({ name: "main", op: "configure", reimbursabilityfigures: [910, 1000, 660] })));
    lines.push(describe(reimbursabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(reimbursabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(reimbursabilityRatio({ name: "main", op: "configure", reimbursabilityfigures: [910, 1000, 660] })));
    lines.push(attempt("bad-op", () => reimbursabilityRatio({ name: "main", op: "peek" } as unknown as ReimbursabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => reimbursabilityRatio({ name: "main", op: "configure", reimbursabilityfigures: [910, 1000, 660] })));
    lines.push(attempt("query-before-configure", () => reimbursabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-reimbursabilityfigures", () => reimbursabilityRatio({ name: "other", op: "configure", reimbursabilityfigures: [] } as unknown as ReimbursabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => reimbursabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as ReimbursabilityRatioSpec)));
    lines.push(attempt("reimbursabilityfigures-on-query", () => reimbursabilityRatio({ name: "main", op: "query", reimbursabilityfigures: [910, 1000, 660], probe: 1 } as unknown as ReimbursabilityRatioSpec)));
    lines.push(attempt("secret-name", () => reimbursabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => reimbursabilityRatio({ name: "main", op: "status", password: "x" } as unknown as ReimbursabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => reimbursabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as ReimbursabilityRatioSpec)));
    lines.push(`clean ${describe(reimbursabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(reimbursabilityRatio({ name: "main", op: "configure", reimbursabilityfigures: [910, 1000, 660] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ReimbursabilityRatioSpec, ReimbursabilityRatioResult>("reimbursabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ReimbursabilityRatioSpec, ReimbursabilityRatioResult>("reimbursabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-reimbursabilityfigures", () =>
      trap<ReimbursabilityRatioSpec, ReimbursabilityRatioResult>("reimbursabilityRatio", { name: "other", op: "configure", reimbursabilityfigures: [] })));
    lines.push(`clean ${describe(reimbursabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(reimbursabilityRatio({ name: "main", op: "configure", reimbursabilityfigures: [910, 1000, 660] })));
    const g = gate({ question: "finish reimbursability-ratio?" });
    const status = reimbursabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
