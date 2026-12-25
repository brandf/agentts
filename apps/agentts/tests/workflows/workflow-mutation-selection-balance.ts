// mutation-selection-balance trap test workflow (sequence 2026-12-25w slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mutationSelectionBalance,
  type MutationSelectionBalanceResult,
  type MutationSelectionBalanceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MutationSelectionBalanceInput { mode: string; label: string }
export interface MutationSelectionBalanceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MutationSelectionBalanceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MutationSelectionBalanceInput,
): MutationSelectionBalanceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mutationSelectionBalance({ name: "main", op: "configure", balance: [0.0001, 0.01] })));
    lines.push(describe(mutationSelectionBalance({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(mutationSelectionBalance({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mutationSelectionBalance({ name: "main", op: "configure", balance: [0.0001, 0.01] })));
    lines.push(attempt("bad-op", () => mutationSelectionBalance({ name: "main", op: "peek" } as unknown as MutationSelectionBalanceSpec)));
    lines.push(attempt("reconfigure", () => mutationSelectionBalance({ name: "main", op: "configure", balance: [0.0001, 0.01] })));
    lines.push(attempt("query-before-configure", () => mutationSelectionBalance({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-balance", () => mutationSelectionBalance({ name: "other", op: "configure", balance: [] } as unknown as MutationSelectionBalanceSpec)));
    lines.push(attempt("bad-probe", () => mutationSelectionBalance({ name: "main", op: "query", probe: 0 } as unknown as MutationSelectionBalanceSpec)));
    lines.push(attempt("balance-on-query", () => mutationSelectionBalance({ name: "main", op: "query", balance: [0.0001, 0.01], probe: 1 } as unknown as MutationSelectionBalanceSpec)));
    lines.push(attempt("secret-name", () => mutationSelectionBalance({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mutationSelectionBalance({ name: "main", op: "status", password: "x" } as unknown as MutationSelectionBalanceSpec)));
    lines.push(attempt("unknown-field", () => mutationSelectionBalance({ name: "main", op: "status", retries: 3 } as unknown as MutationSelectionBalanceSpec)));
    lines.push(`clean ${describe(mutationSelectionBalance({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mutationSelectionBalance({ name: "main", op: "configure", balance: [0.0001, 0.01] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MutationSelectionBalanceSpec, MutationSelectionBalanceResult>("mutationSelectionBalance", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MutationSelectionBalanceSpec, MutationSelectionBalanceResult>("mutationSelectionBalance", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-balance", () =>
      trap<MutationSelectionBalanceSpec, MutationSelectionBalanceResult>("mutationSelectionBalance", { name: "other", op: "configure", balance: [] })));
    lines.push(`clean ${describe(mutationSelectionBalance({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mutationSelectionBalance({ name: "main", op: "configure", balance: [0.0001, 0.01] })));
    const g = gate({ question: "finish mutation-selection-balance?" });
    const status = mutationSelectionBalance({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
