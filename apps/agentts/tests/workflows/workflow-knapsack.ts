// knapsack trap test workflow (PM
// 2026-12-23o slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  knapsack,
  type KnapsackResult,
  type KnapsackSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KnapsackInput { mode: string; label: string }
export interface KnapsackOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KnapsackResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:picks=${r.picks.join(",") || "-"}:detail=${r.detail.join(",") || "-"}`;
}

export default function run(
  input: KnapsackInput,
): KnapsackOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "alpha", weight: 3, value: 4 })));
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "beta", weight: 4, value: 5 })));
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "gamma", weight: 5, value: 7 })));
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "delta", weight: 2, value: 3 })));
    lines.push(describe(knapsack({ name: "shared", op: "select", capacity: 7 })));
    lines.push(describe(knapsack({ name: "shared", op: "select", capacity: 5 })));
    lines.push(describe(knapsack({ name: "shared", op: "status", item: "gamma" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "alpha", weight: 3, value: 4 })));
    lines.push(attempt("bad-op", () => knapsack({ name: "shared", op: "peek" } as unknown as KnapsackSpec)));
    lines.push(attempt("duplicate-item", () => knapsack({ name: "shared", op: "addItem", item: "alpha", weight: 1, value: 1 })));
    lines.push(attempt("zero-weight", () => knapsack({ name: "shared", op: "addItem", item: "beta", weight: 0, value: 5 })));
    lines.push(attempt("negative-value", () => knapsack({ name: "shared", op: "addItem", item: "beta", weight: 4, value: -5 })));
    lines.push(attempt("over-capacity", () => knapsack({ name: "shared", op: "select", capacity: 10001 })));
    lines.push(attempt("unknown-item", () => knapsack({ name: "shared", op: "status", item: "ghost" })));
    lines.push(attempt("capacity-on-add", () => knapsack({ name: "shared", op: "addItem", item: "beta", weight: 4, value: 5, capacity: 7 })));
    lines.push(attempt("secret-name", () => knapsack({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => knapsack({ name: "shared", op: "status", password: "x" } as unknown as KnapsackSpec)));
    lines.push(attempt("unknown-field", () => knapsack({ name: "shared", op: "status", retries: 3 } as unknown as KnapsackSpec)));
    lines.push(`clean ${describe(knapsack({ name: "shared", op: "addItem", item: "beta", weight: 4, value: 5 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "alpha", weight: 3, value: 4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KnapsackSpec, KnapsackResult>("knapsack", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KnapsackSpec, KnapsackResult>("knapsack", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-weight-garbage", () =>
      trap<KnapsackSpec, KnapsackResult>("knapsack", { name: "shared", op: "addItem", item: "beta", weight: "heavy", value: 5 })));
    lines.push(`clean ${describe(knapsack({ name: "shared", op: "select", capacity: 3 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "alpha", weight: 3, value: 4 })));
    const g = gate({ question: "finish knapsack?" });
    lines.push(describe(knapsack({ name: "shared", op: "addItem", item: "beta", weight: 4, value: 5 })));
    const status = knapsack({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
