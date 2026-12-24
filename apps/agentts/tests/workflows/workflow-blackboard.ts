// Blackboard trap test workflow (PM
// 2026-12-23i slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  blackboard,
  type BlackboardResult,
  type BlackboardSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BlackboardInput { mode: string; label: string }
export interface BlackboardOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BlackboardResult): string {
  return `${r.name}:${r.op}:${r.status}:id=${r.id}:topic=${r.topic}` +
    `:claimedBy=${r.claimedBy}:open=[${r.open.join(",")}]` +
    `:claimed=[${r.claimed.join(",")}]` +
    `:resolved=[${r.resolved.join(",")}]`;
}

export default function run(
  input: BlackboardInput,
): BlackboardOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = blackboard({ name: "board", op: "post", id: "t1",
      topic: "plan", payload: { goal: "ship" } });
    lines.push(describe(first));
    lines.push(describe(blackboard({ name: "board", op: "post", id: "t2",
      topic: "review" })));
    lines.push(describe(blackboard({ name: "board", op: "claim",
      id: "t1", by: "ada" })));
    lines.push(describe(blackboard({ name: "board", op: "resolve",
      id: "t1", by: "ada", result: { ok: true } })));
    lines.push(describe(blackboard({ name: "board", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(blackboard({ name: "board", op: "post", id: "t1",
      topic: "plan" })));
    lines.push(describe(blackboard({ name: "board", op: "post", id: "t2",
      topic: "review" })));
    lines.push(describe(blackboard({ name: "board", op: "claim",
      id: "t1", by: "ada" })));
    lines.push(describe(blackboard({ name: "board", op: "resolve",
      id: "t1", by: "ada" })));
    lines.push(attempt("bad-op", () => blackboard(
      { name: "board", op: "peek" } as unknown as BlackboardSpec)));
    lines.push(attempt("duplicate-post", () => blackboard(
      { name: "board", op: "post", id: "t2", topic: "review" })));
    lines.push(attempt("claim-unknown", () => blackboard(
      { name: "board", op: "claim", id: "ghost", by: "bob" })));
    lines.push(attempt("double-claim", () => blackboard(
      { name: "board", op: "claim", id: "t1", by: "bob" })));
    lines.push(attempt("resolve-non-claimant", () => blackboard(
      { name: "board", op: "resolve", id: "t2", by: "bob" })));
    lines.push(attempt("resolve-resolved", () => blackboard(
      { name: "board", op: "resolve", id: "t1", by: "ada" })));
    lines.push(attempt("secret-in-payload", () => blackboard(
      { name: "board", op: "post", id: "t3", topic: "plan",
        payload: { apiToken: "y" } })));
    lines.push(attempt("secret-name", () => blackboard(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => blackboard(
      { name: "board", op: "status",
        password: "x" } as unknown as BlackboardSpec)));
    lines.push(attempt("unknown-field", () => blackboard(
      { name: "board", op: "status",
        retries: 3 } as unknown as BlackboardSpec)));
    lines.push(attempt("id-on-status", () => blackboard(
      { name: "board", op: "status", id: "t1" })));
    lines.push(`clean ${describe(blackboard(
      { name: "board", op: "claim", id: "t2", by: "bob" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(blackboard({ name: "board", op: "post", id: "t1",
      topic: "plan" })));
    lines.push(describe(blackboard({ name: "board", op: "claim",
      id: "t1", by: "ada" })));
    lines.push(attempt("direct-garbage", () =>
      trap<BlackboardSpec, BlackboardResult>("blackboard", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BlackboardSpec, BlackboardResult>("blackboard", {
        name: "board", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-double-claim", () =>
      trap<BlackboardSpec, BlackboardResult>("blackboard", {
        name: "board", op: "claim", id: "t1", by: "bob",
      })));
    lines.push(`clean ${describe(blackboard(
      { name: "board", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(blackboard({ name: "board", op: "post", id: "t1",
      topic: "plan" })));
    lines.push(describe(blackboard({ name: "board", op: "claim",
      id: "t1", by: "ada" })));
    const g = gate({ question: "finish blackboard?" });
    lines.push(describe(blackboard({ name: "board", op: "resolve",
      id: "t1", by: "ada" })));
    const status = blackboard({ name: "board", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
