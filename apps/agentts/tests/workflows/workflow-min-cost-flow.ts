// min-cost-flow trap test workflow (PM
// 2026-12-23s slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  minCostFlow,
  type MinCostFlowResult,
  type MinCostFlowSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MinCostFlowInput { mode: string; label: string }
export interface MinCostFlowOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MinCostFlowResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:flows=${r.flows.join(";") || "-"}`;
}

export default function run(
  input: MinCostFlowInput,
): MinCostFlowOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 2, cost: 1 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "b", capacity: 2, cost: 3 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "a", to: "t", capacity: 2, cost: 1 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "b", to: "t", capacity: 2, cost: 1 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "a", to: "b", capacity: 1, cost: 1 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "flow", source: "s", sink: "t", amount: 3 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 2, cost: 1 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "a", to: "t", capacity: 2, cost: 1 })));
    lines.push(attempt("bad-op", () => minCostFlow({ name: "pipe", op: "peek" } as unknown as MinCostFlowSpec)));
    lines.push(attempt("self-edge", () => minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "s", capacity: 1, cost: 1 })));
    lines.push(attempt("duplicate-edge", () => minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 9, cost: 9 })));
    lines.push(attempt("infeasible-amount", () => minCostFlow({ name: "pipe", op: "flow", source: "s", sink: "t", amount: 99 })));
    lines.push(attempt("unknown-sink", () => minCostFlow({ name: "pipe", op: "flow", source: "s", sink: "zz", amount: 1 })));
    lines.push(attempt("same-source-sink", () => minCostFlow({ name: "pipe", op: "flow", source: "s", sink: "s", amount: 1 })));
    lines.push(attempt("amount-on-add-edge", () => minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "t", capacity: 1, cost: 1, amount: 1 })));
    lines.push(attempt("bad-capacity", () => minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "t", capacity: 0, cost: 1 })));
    lines.push(attempt("secret-name", () => minCostFlow({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => minCostFlow({ name: "pipe", op: "status", password: "x" } as unknown as MinCostFlowSpec)));
    lines.push(attempt("unknown-field", () => minCostFlow({ name: "pipe", op: "status", retries: 3 } as unknown as MinCostFlowSpec)));
    lines.push(`clean ${describe(minCostFlow({ name: "pipe", op: "flow", source: "s", sink: "t", amount: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "t", capacity: 3, cost: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MinCostFlowSpec, MinCostFlowResult>("minCostFlow", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MinCostFlowSpec, MinCostFlowResult>("minCostFlow", { name: "pipe", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-capacity-garbage", () =>
      trap<MinCostFlowSpec, MinCostFlowResult>("minCostFlow", { name: "pipe", op: "add-edge", from: "s", to: "a", capacity: "wide", cost: 1 })));
    lines.push(`clean ${describe(minCostFlow({ name: "pipe", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 2, cost: 1 })));
    lines.push(describe(minCostFlow({ name: "pipe", op: "add-edge", from: "a", to: "t", capacity: 2, cost: 2 })));
    const g = gate({ question: "finish min-cost-flow?" });
    const status = minCostFlow({ name: "pipe", op: "flow", source: "s", sink: "t", amount: 2 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
