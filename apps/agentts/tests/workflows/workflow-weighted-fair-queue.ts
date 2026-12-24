// weighted-fair-queue trap test workflow (PM
// 2026-12-23n slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  weightedFairQueue,
  type WeightedFairQueueResult,
  type WeightedFairQueueSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WeightedFairQueueInput { mode: string; label: string }
export interface WeightedFairQueueOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WeightedFairQueueResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: WeightedFairQueueInput,
): WeightedFairQueueOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 2, item: "a1", size: 2 })));
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "slow", weight: 1, item: "b1", size: 2 })));
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 2, item: "a2", size: 2 })));
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "slow", weight: 1, item: "b2", size: 1 })));
    lines.push(describe(weightedFairQueue({ name: "shared", op: "dequeue" })));
    lines.push(describe(weightedFairQueue({ name: "shared", op: "dequeue" })));
    lines.push(describe(weightedFairQueue({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 2, item: "a1", size: 2 })));
    lines.push(attempt("bad-op", () => weightedFairQueue({ name: "shared", op: "peek" } as unknown as WeightedFairQueueSpec)));
    lines.push(attempt("weight-change", () => weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 3, item: "a2", size: 3 })));
    lines.push(attempt("indivisible", () => weightedFairQueue({ name: "shared", op: "enqueue", queue: "slow", weight: 3, item: "b1", size: 1 })));
    lines.push(attempt("duplicate-item", () => weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 2, item: "a1", size: 2 })));
    lines.push(attempt("dequeue-unknown-queue", () => weightedFairQueue({ name: "shared", op: "dequeue", queue: "ghost" })));
    lines.push(attempt("bad-size", () => weightedFairQueue({ name: "shared", op: "enqueue", queue: "slow", weight: 1, item: "b1", size: 0 })));
    lines.push(attempt("item-on-status", () => weightedFairQueue({ name: "shared", op: "status", item: "a1" })));
    lines.push(attempt("secret-name", () => weightedFairQueue({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => weightedFairQueue({ name: "shared", op: "status", password: "x" } as unknown as WeightedFairQueueSpec)));
    lines.push(attempt("unknown-field", () => weightedFairQueue({ name: "shared", op: "status", retries: 3 } as unknown as WeightedFairQueueSpec)));
    lines.push(`clean ${describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "slow", weight: 1, item: "b1", size: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 2, item: "a1", size: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WeightedFairQueueSpec, WeightedFairQueueResult>("weightedFairQueue", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WeightedFairQueueSpec, WeightedFairQueueResult>("weightedFairQueue", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-size-garbage", () =>
      trap<WeightedFairQueueSpec, WeightedFairQueueResult>("weightedFairQueue", { name: "shared", op: "enqueue", queue: "slow", weight: 1, item: "b1", size: "2" })));
    lines.push(`clean ${describe(weightedFairQueue({ name: "shared", op: "dequeue" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "fast", weight: 2, item: "a1", size: 2 })));
    const g = gate({ question: "finish weighted-fair-queue?" });
    lines.push(describe(weightedFairQueue({ name: "shared", op: "enqueue", queue: "slow", weight: 1, item: "b1", size: 2 })));
    const status = weightedFairQueue({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
