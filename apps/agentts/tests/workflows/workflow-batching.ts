// Batching trap test workflow (PM 2026-12-23g
// slice 2). Modes: basic/mock (size flush, manual
// partial flush, age flush, status), hostile (bad
// op/item/size/maxAgeMs, threshold drift, empty
// flush, secret name/item/field, unknown field
// refusals caught by name around clean adds),
// direct-hostile, kill (add, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, flushes on).
import {
  batching,
  gate,
  sleep,
  type BatchingResult,
  type BatchingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BatchingInput { mode: string; label: string }
export interface BatchingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { flushed?: boolean };
    return `${label} UNEXPECTED-OK flushed=${r?.flushed}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BatchingResult): string {
  return `${r.name}:${r.op}:item=${r.item}:pending=[${r.pending.join(",")}]` +
    `:flushed=${r.flushed}:batch=${r.batch ? `[${r.batch.join(",")}]` : "null"}` +
    `:idx=${r.batchIndex}:reason=${r.flushReason}:partial=${r.partial}` +
    `:flushes=${r.flushCount}`;
}

export default function run(input: BatchingInput): BatchingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(batching({ name: "out", op: "add", item: "alpha", size: 3 })));
    lines.push(describe(batching({ name: "out", op: "add", item: "bravo", size: 3 })));
    const full = batching({ name: "out", op: "add", item: "charlie", size: 3 });
    lines.push(describe(full));
    lines.push(describe(batching({ name: "out", op: "add", item: "delta", size: 3 })));
    lines.push(describe(batching({ name: "out", op: "status" })));
    lines.push(describe(batching({ name: "out", op: "flush" })));
    lines.push(describe(batching(
      { name: "aged", op: "add", item: "echo", size: 10, maxAgeMs: 100 })));
    sleep({ ms: 250 });
    lines.push(describe(batching(
      { name: "aged", op: "add", item: "foxtrot", size: 10, maxAgeMs: 100 })));
    lines.push(describe(batching({ name: "aged", op: "flush" })));
    return { value: `${input.mode}:${describe(full)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(batching({ name: "out", op: "add", item: "alpha", size: 3 })));
    lines.push(attempt("bad-op", () => batching(
      { name: "out", op: "drain" } as unknown as BatchingSpec)));
    lines.push(attempt("bad-item", () => batching(
      { name: "out", op: "add", item: "../x", size: 3 })));
    lines.push(attempt("size-zero", () => batching(
      { name: "out", op: "add", item: "bravo", size: 0 })));
    lines.push(attempt("size-oversized", () => batching(
      { name: "out", op: "add", item: "bravo", size: 257 })));
    lines.push(attempt("size-drift", () => batching(
      { name: "out", op: "add", item: "bravo", size: 4 })));
    lines.push(attempt("age-too-small", () => batching(
      { name: "out", op: "add", item: "bravo", size: 3, maxAgeMs: 10 })));
    lines.push(attempt("empty-flush", () => batching(
      { name: "never", op: "flush" })));
    lines.push(attempt("flush-with-item", () => batching(
      { name: "out", op: "flush", item: "bravo" })));
    lines.push(attempt("secret-item", () => batching(
      { name: "out", op: "add", item: "apiKey", size: 3 })));
    lines.push(attempt("secret-name", () => batching(
      { name: "apiKey", op: "add", item: "bravo", size: 3 })));
    lines.push(attempt("secret-field", () => batching(
      { name: "out", op: "add", item: "bravo", size: 3, password: "y" } as unknown as BatchingSpec)));
    lines.push(attempt("unknown-field", () => batching(
      { name: "out", op: "add", item: "bravo", size: 3, retries: 3 } as unknown as BatchingSpec)));
    lines.push(`clean ${describe(batching({ name: "out", op: "flush" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(batching({ name: "out", op: "add", item: "alpha", size: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BatchingSpec, BatchingResult>("batching", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BatchingSpec, BatchingResult>("batching", {
        name: "out", op: "add", item: "bravo", size: 2, apiToken: "y",
      })));
    lines.push(attempt("direct-no-size", () =>
      trap<BatchingSpec, BatchingResult>("batching", {
        name: "fresh", op: "add", item: "bravo",
      })));
    lines.push(`clean ${describe(batching({ name: "out", op: "add", item: "bravo", size: 2 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(batching({ name: "out", op: "add", item: "alpha", size: 2 })));
    const g = gate({ question: "finish batching?" });
    const full = batching({ name: "out", op: "add", item: "bravo", size: 2 });
    lines.push(describe(full));
    const next = batching({ name: "out", op: "add", item: "charlie", size: 2 });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(full)}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
