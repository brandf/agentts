// Priority-queue trap test workflow (PM 2026-12-23f
// slice 3). Modes: basic/mock (enqueue low/high/
// mid/high2, dequeue order high,high2 FIFO,mid,low;
// nack redelivers, ack settles, bounded nack
// dead-letters, empty dequeue), hostile (duplicate
// live item, ack/nack unknown delivery, bad op/
// item/priority/maxDeliveries, oversized/secret
// payload, secret, unknown-field refusals caught by
// name around a clean dequeue), direct-hostile,
// kill (enqueue two, dequeue one, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays ops exactly once, acks, dequeues
// next).
import {
  gate,
  priorityQueue,
  type PriorityQueueResult,
  type PriorityQueueSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PriorityQueueInput { mode: string; label: string }
export interface PriorityQueueOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PriorityQueueResult): string {
  return `${r.name}:${r.op}:status=${r.status}:item=${r.item}` +
    `:prio=${r.priority}:delivery=${r.deliveryId}:attempts=${r.attempts}` +
    `:pending=[${r.pending.join(",")}]:inflight=[${r.inflight.join(",")}]` +
    `:dead=[${r.dead.join(",")}]`;
}
const enq = (item: string, priority: number, maxDeliveries?: number) =>
  priorityQueue({ name: "work", op: "enqueue", item, priority,
    payload: { item }, ...(maxDeliveries ? { maxDeliveries } : {}) });
const deq = () => priorityQueue({ name: "work", op: "dequeue" });

export default function run(input: PriorityQueueInput): PriorityQueueOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(enq("low", 1)));
    lines.push(describe(enq("high", 10)));
    lines.push(describe(enq("mid", 5)));
    lines.push(describe(enq("high2", 10)));
    const d1 = deq(); lines.push(describe(d1));
    lines.push(describe(priorityQueue({
      name: "work", op: "nack", deliveryId: d1.deliveryId!,
    })));
    const d2 = deq(); lines.push(describe(d2));
    lines.push(describe(priorityQueue({
      name: "work", op: "ack", deliveryId: d2.deliveryId!,
    })));
    lines.push(describe(deq()));
    lines.push(describe(deq()));
    lines.push(describe(deq()));
    const empty = deq(); lines.push(describe(empty));
    // Bounded redelivery: maxDeliveries 2 dead-letters.
    lines.push(describe(enq("flaky", 7, 2)));
    const f1 = deq(); lines.push(describe(f1));
    lines.push(describe(priorityQueue({
      name: "work", op: "nack", deliveryId: f1.deliveryId!,
    })));
    const f2 = deq(); lines.push(describe(f2));
    const dead = priorityQueue({
      name: "work", op: "nack", deliveryId: f2.deliveryId!,
    });
    lines.push(describe(dead));
    return { value: `${input.mode}:${describe(dead)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(enq("job-a", 5)));
    lines.push(attempt("duplicate-live", () => enq("job-a", 9)));
    lines.push(attempt("ack-unknown", () => priorityQueue(
      { name: "work", op: "ack", deliveryId: "job-a#1" })));
    lines.push(attempt("nack-unknown", () => priorityQueue(
      { name: "work", op: "nack", deliveryId: "nope#1" })));
    lines.push(attempt("bad-op", () => priorityQueue(
      { name: "work", op: "peek" } as unknown as PriorityQueueSpec)));
    lines.push(attempt("bad-item", () => enq("../escape", 1)));
    lines.push(attempt("bad-priority", () => enq("job-b", 1001)));
    lines.push(attempt("bad-max-deliveries", () => enq("job-b", 1, 11)));
    lines.push(attempt("oversized-payload", () => priorityQueue({
      name: "work", op: "enqueue", item: "job-b",
      payload: "x".repeat(20_000),
    })));
    lines.push(attempt("secret-payload", () => priorityQueue({
      name: "work", op: "enqueue", item: "job-b",
      payload: { apiKey: "y" },
    })));
    lines.push(attempt("secret-item", () => enq("apiKey", 1)));
    lines.push(attempt("secret-name", () => priorityQueue(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => priorityQueue({
      name: "work", op: "status", password: "y",
    } as unknown as PriorityQueueSpec)));
    lines.push(attempt("unknown-field", () => priorityQueue({
      name: "work", op: "status", retries: 3,
    } as unknown as PriorityQueueSpec)));
    const clean = deq();
    lines.push(`clean ${describe(clean)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(enq("job-a", 5)));
    lines.push(attempt("direct-garbage", () =>
      trap<PriorityQueueSpec, PriorityQueueResult>("priorityQueue", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PriorityQueueSpec, PriorityQueueResult>("priorityQueue", {
        name: "work", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-duplicate", () =>
      trap<PriorityQueueSpec, PriorityQueueResult>("priorityQueue", {
        name: "work", op: "enqueue", item: "job-a", priority: 1,
      })));
    const clean = deq();
    lines.push(`clean ${describe(clean)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(enq("first", 10)));
    lines.push(describe(enq("second", 1)));
    const d = deq(); lines.push(describe(d));
    const g = gate({ question: "finish queue?" });
    lines.push(describe(priorityQueue({
      name: "work", op: "ack", deliveryId: d.deliveryId!,
    })));
    const next = deq(); lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
