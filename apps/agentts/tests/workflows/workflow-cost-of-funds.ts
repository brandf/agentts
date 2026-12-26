// cost-of-funds trap test workflow (sequence 2026-12-25an slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  costOfFunds,
  type CostOfFundsResult,
  type CostOfFundsSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CostOfFundsInput { mode: string; label: string }
export interface CostOfFundsOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CostOfFundsResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CostOfFundsInput,
): CostOfFundsOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(costOfFunds({ name: "main", op: "configure", coffigures: [30, 1000, 400] })));
    lines.push(describe(costOfFunds({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(costOfFunds({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(costOfFunds({ name: "main", op: "configure", coffigures: [30, 1000, 400] })));
    lines.push(attempt("bad-op", () => costOfFunds({ name: "main", op: "peek" } as unknown as CostOfFundsSpec)));
    lines.push(attempt("reconfigure", () => costOfFunds({ name: "main", op: "configure", coffigures: [30, 1000, 400] })));
    lines.push(attempt("query-before-configure", () => costOfFunds({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-coffigures", () => costOfFunds({ name: "other", op: "configure", coffigures: [] } as unknown as CostOfFundsSpec)));
    lines.push(attempt("bad-probe", () => costOfFunds({ name: "main", op: "query", probe: 0 } as unknown as CostOfFundsSpec)));
    lines.push(attempt("coffigures-on-query", () => costOfFunds({ name: "main", op: "query", coffigures: [30, 1000, 400], probe: 1 } as unknown as CostOfFundsSpec)));
    lines.push(attempt("secret-name", () => costOfFunds({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => costOfFunds({ name: "main", op: "status", password: "x" } as unknown as CostOfFundsSpec)));
    lines.push(attempt("unknown-field", () => costOfFunds({ name: "main", op: "status", retries: 3 } as unknown as CostOfFundsSpec)));
    lines.push(`clean ${describe(costOfFunds({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(costOfFunds({ name: "main", op: "configure", coffigures: [30, 1000, 400] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CostOfFundsSpec, CostOfFundsResult>("costOfFunds", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CostOfFundsSpec, CostOfFundsResult>("costOfFunds", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-coffigures", () =>
      trap<CostOfFundsSpec, CostOfFundsResult>("costOfFunds", { name: "other", op: "configure", coffigures: [] })));
    lines.push(`clean ${describe(costOfFunds({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(costOfFunds({ name: "main", op: "configure", coffigures: [30, 1000, 400] })));
    const g = gate({ question: "finish cost-of-funds?" });
    const status = costOfFunds({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
