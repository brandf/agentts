// Outbox trap test workflow (PM 2026-12-23h
// slice 5). Modes: basic/mock (publish x2, pending,
// ack, pending redelivers unacked, republish acked
// refused, duplicate publish named, ack, status),
// hostile (bad id/op, publish without payload,
// payload conflict, ack unknown/double, fields on
// wrong op, secret name/id/field, unknown field
// refusals caught by name around clean messages),
// direct-hostile, kill (publish, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, pending redelivers,
// ack on).
import {
  gate,
  outbox,
  type OutboxResult,
  type OutboxSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OutboxInput { mode: string; label: string }
export interface OutboxOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OutboxResult): string {
  return `${r.name}:${r.op}:${r.id}:${r.status}` +
    `:pending=[${r.pendingIds.join(",")}]:published=${r.published}` +
    `:acked=${r.acked}`;
}

export default function run(input: OutboxInput): OutboxOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(outbox(
      { name: "mail", op: "publish", id: "m1", payload: "hello" })));
    lines.push(describe(outbox(
      { name: "mail", op: "publish", id: "m2", payload: "world" })));
    const pending = outbox({ name: "mail", op: "pending" });
    lines.push(describe(pending));
    lines.push(describe(outbox({ name: "mail", op: "ack", id: "m1" })));
    lines.push(describe(outbox({ name: "mail", op: "pending" })));
    lines.push(attempt("republish-acked", () => outbox(
      { name: "mail", op: "publish", id: "m1", payload: "hello" })));
    lines.push(describe(outbox(
      { name: "mail", op: "publish", id: "m2", payload: "world" })));
    lines.push(describe(outbox({ name: "mail", op: "ack", id: "m2" })));
    lines.push(describe(outbox({ name: "mail", op: "status" })));
    return { value: `${input.mode}:${describe(pending)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(outbox(
      { name: "mail", op: "publish", id: "m1", payload: "hello" })));
    lines.push(attempt("bad-id", () => outbox(
      { name: "mail", op: "publish", id: "../x", payload: "y" })));
    lines.push(attempt("bad-op", () => outbox(
      { name: "mail", op: "peek" } as unknown as OutboxSpec)));
    lines.push(attempt("publish-no-payload", () => outbox(
      { name: "mail", op: "publish", id: "m2" })));
    lines.push(attempt("publish-conflict", () => outbox(
      { name: "mail", op: "publish", id: "m1", payload: "other" })));
    lines.push(attempt("ack-unknown", () => outbox(
      { name: "mail", op: "ack", id: "m9" })));
    lines.push(describe(outbox({ name: "mail", op: "ack", id: "m1" })));
    lines.push(attempt("double-ack", () => outbox(
      { name: "mail", op: "ack", id: "m1" })));
    lines.push(attempt("payload-on-ack", () => outbox(
      { name: "mail", op: "ack", id: "m1", payload: "y" })));
    lines.push(attempt("id-on-pending", () => outbox(
      { name: "mail", op: "pending", id: "m1" })));
    lines.push(attempt("secret-id", () => outbox(
      { name: "mail", op: "publish", id: "apiKey", payload: "y" })));
    lines.push(attempt("secret-name", () => outbox(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => outbox(
      { name: "mail", op: "status",
        password: "y" } as unknown as OutboxSpec)));
    lines.push(attempt("unknown-field", () => outbox(
      { name: "mail", op: "status",
        retries: 3 } as unknown as OutboxSpec)));
    lines.push(`clean ${describe(outbox(
      { name: "mail", op: "publish", id: "m2", payload: "world" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(outbox(
      { name: "mail", op: "publish", id: "m1", payload: "hello" })));
    lines.push(attempt("direct-garbage", () =>
      trap<OutboxSpec, OutboxResult>("outbox", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OutboxSpec, OutboxResult>("outbox", {
        name: "mail", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-ack-unknown", () =>
      trap<OutboxSpec, OutboxResult>("outbox", {
        name: "mail", op: "ack", id: "m9",
      })));
    lines.push(`clean ${describe(outbox(
      { name: "mail", op: "ack", id: "m1" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(outbox(
      { name: "mail", op: "publish", id: "m1", payload: "hello" })));
    const g = gate({ question: "finish outbox?" });
    lines.push(describe(outbox({ name: "mail", op: "pending" })));
    lines.push(describe(outbox({ name: "mail", op: "ack", id: "m1" })));
    const status = outbox({ name: "mail", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
