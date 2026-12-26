// expense-ratio trap test workflow (sequence 2026-12-25ap slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  expenseRatio,
  type ExpenseRatioResult,
  type ExpenseRatioSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ExpenseRatioInput { mode: string; label: string }
export interface ExpenseRatioOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ExpenseRatioResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ExpenseRatioInput,
): ExpenseRatioOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(expenseRatio({ name: "main", op: "configure", expensefigures: [300, 1000, 120] })));
    lines.push(describe(expenseRatio({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(expenseRatio({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(expenseRatio({ name: "main", op: "configure", expensefigures: [300, 1000, 120] })));
    lines.push(attempt("bad-op", () => expenseRatio({ name: "main", op: "peek" } as unknown as ExpenseRatioSpec)));
    lines.push(attempt("reconfigure", () => expenseRatio({ name: "main", op: "configure", expensefigures: [300, 1000, 120] })));
    lines.push(attempt("query-before-configure", () => expenseRatio({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-expensefigures", () => expenseRatio({ name: "other", op: "configure", expensefigures: [] } as unknown as ExpenseRatioSpec)));
    lines.push(attempt("bad-probe", () => expenseRatio({ name: "main", op: "query", probe: 0 } as unknown as ExpenseRatioSpec)));
    lines.push(attempt("expensefigures-on-query", () => expenseRatio({ name: "main", op: "query", expensefigures: [300, 1000, 120], probe: 1 } as unknown as ExpenseRatioSpec)));
    lines.push(attempt("secret-name", () => expenseRatio({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => expenseRatio({ name: "main", op: "status", password: "x" } as unknown as ExpenseRatioSpec)));
    lines.push(attempt("unknown-field", () => expenseRatio({ name: "main", op: "status", retries: 3 } as unknown as ExpenseRatioSpec)));
    lines.push(`clean ${describe(expenseRatio({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(expenseRatio({ name: "main", op: "configure", expensefigures: [300, 1000, 120] })));
    lines.push(attempt("direct-garbage", () =>
      trap<ExpenseRatioSpec, ExpenseRatioResult>("expenseRatio", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ExpenseRatioSpec, ExpenseRatioResult>("expenseRatio", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-expensefigures", () =>
      trap<ExpenseRatioSpec, ExpenseRatioResult>("expenseRatio", { name: "other", op: "configure", expensefigures: [] })));
    lines.push(`clean ${describe(expenseRatio({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(expenseRatio({ name: "main", op: "configure", expensefigures: [300, 1000, 120] })));
    const g = gate({ question: "finish expense-ratio?" });
    const status = expenseRatio({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
