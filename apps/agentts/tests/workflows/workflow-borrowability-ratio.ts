// borrowability-ratio trap test workflow (sequence 2026-12-25cu slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  borrowabilityRatio,
  type BorrowabilityRatioResult,
  type BorrowabilityRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BorrowabilityRatioInput { mode: string; label: string }
export interface BorrowabilityRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BorrowabilityRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BorrowabilityRatioInput,
): BorrowabilityRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(borrowabilityRatio({ name: "main", op: "configure", borrowabilityfigures: [560, 1000, 240] })));
    lines.push(describe(borrowabilityRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(borrowabilityRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(borrowabilityRatio({ name: "main", op: "configure", borrowabilityfigures: [560, 1000, 240] })));
    lines.push(attempt("bad-op", () => borrowabilityRatio({ name: "main", op: "peek" } as unknown as BorrowabilityRatioSpec)));
    lines.push(attempt("reconfigure", () => borrowabilityRatio({ name: "main", op: "configure", borrowabilityfigures: [560, 1000, 240] })));
    lines.push(attempt("query-before-configure", () => borrowabilityRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-borrowabilityfigures", () => borrowabilityRatio({ name: "other", op: "configure", borrowabilityfigures: [] } as unknown as BorrowabilityRatioSpec)));
    lines.push(attempt("bad-probe", () => borrowabilityRatio({ name: "main", op: "query", probe: 0 } as unknown as BorrowabilityRatioSpec)));
    lines.push(attempt("borrowabilityfigures-on-query", () => borrowabilityRatio({ name: "main", op: "query", borrowabilityfigures: [560, 1000, 240], probe: 1 } as unknown as BorrowabilityRatioSpec)));
    lines.push(attempt("secret-name", () => borrowabilityRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => borrowabilityRatio({ name: "main", op: "status", password: "x" } as unknown as BorrowabilityRatioSpec)));
    lines.push(attempt("unknown-field", () => borrowabilityRatio({ name: "main", op: "status", retries: 3 } as unknown as BorrowabilityRatioSpec)));
    lines.push(`clean ${describe(borrowabilityRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(borrowabilityRatio({ name: "main", op: "configure", borrowabilityfigures: [560, 1000, 240] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BorrowabilityRatioSpec, BorrowabilityRatioResult>("borrowabilityRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BorrowabilityRatioSpec, BorrowabilityRatioResult>("borrowabilityRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-borrowabilityfigures", () =>
      trap<BorrowabilityRatioSpec, BorrowabilityRatioResult>("borrowabilityRatio", { name: "other", op: "configure", borrowabilityfigures: [] })));
    lines.push(`clean ${describe(borrowabilityRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(borrowabilityRatio({ name: "main", op: "configure", borrowabilityfigures: [560, 1000, 240] })));
    const g = gate({ question: "finish borrowability-ratio?" });
    const status = borrowabilityRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
