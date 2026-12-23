// Fencing trap test workflow (PM 2026-12-23h
// slice 4). Modes: basic/mock (acquire, write,
// supersede, stale write refused, write, release,
// status free, re-acquire higher token), hostile
// (bad holder/op, write without token/value, future
// token, non-holder write, stale release, fields on
// wrong op, secret name/holder/field, unknown field
// refusals caught by name around a clean write),
// direct-hostile, kill (acquire, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, tokens on).
import {
  fencing,
  gate,
  type FencingResult,
  type FencingSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FencingInput { mode: string; label: string }
export interface FencingOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FencingResult): string {
  return `${r.name}:${r.op}:${r.holder}:${r.status}:token=${r.token}` +
    `:current=${r.currentHolder}:value=${r.value}`;
}

export default function run(input: FencingInput): FencingOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fencing(
      { name: "db", holder: "alice", op: "acquire" })));
    lines.push(describe(fencing(
      { name: "db", holder: "alice", op: "write", token: 1, value: "v1" })));
    lines.push(describe(fencing(
      { name: "db", holder: "bob", op: "acquire" })));
    lines.push(attempt("stale-write", () => fencing(
      { name: "db", holder: "alice", op: "write", token: 1, value: "stale" })));
    const written = fencing(
      { name: "db", holder: "bob", op: "write", token: 2, value: "v2" });
    lines.push(describe(written));
    lines.push(describe(fencing(
      { name: "db", holder: "bob", op: "release", token: 2 })));
    lines.push(describe(fencing(
      { name: "db", holder: "bob", op: "status" })));
    lines.push(describe(fencing(
      { name: "db", holder: "carol", op: "acquire" })));
    return { value: `${input.mode}:${describe(written)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fencing(
      { name: "db", holder: "alice", op: "acquire" })));
    lines.push(attempt("bad-holder", () => fencing(
      { name: "db", holder: "../x", op: "acquire" })));
    lines.push(attempt("bad-op", () => fencing(
      { name: "db", holder: "alice", op: "peek" } as unknown as FencingSpec)));
    lines.push(attempt("write-no-token", () => fencing(
      { name: "db", holder: "alice", op: "write", value: "v" })));
    lines.push(attempt("write-no-value", () => fencing(
      { name: "db", holder: "alice", op: "write", token: 1 })));
    lines.push(attempt("future-token", () => fencing(
      { name: "db", holder: "alice", op: "write", token: 99, value: "v" })));
    lines.push(attempt("non-holder-write", () => fencing(
      { name: "db", holder: "bob", op: "write", token: 1, value: "v" })));
    lines.push(describe(fencing(
      { name: "db", holder: "bob", op: "acquire" })));
    lines.push(attempt("stale-release", () => fencing(
      { name: "db", holder: "alice", op: "release", token: 1 })));
    lines.push(attempt("token-on-acquire", () => fencing(
      { name: "db", holder: "carol", op: "acquire", token: 3 })));
    lines.push(attempt("value-on-release", () => fencing(
      { name: "db", holder: "bob", op: "release", token: 2, value: "v" })));
    lines.push(attempt("secret-holder", () => fencing(
      { name: "db", holder: "apiKey", op: "acquire" })));
    lines.push(attempt("secret-name", () => fencing(
      { name: "apiKey", holder: "bob", op: "status" })));
    lines.push(attempt("secret-field", () => fencing(
      { name: "db", holder: "bob", op: "status",
        password: "y" } as unknown as FencingSpec)));
    lines.push(attempt("unknown-field", () => fencing(
      { name: "db", holder: "bob", op: "status",
        retries: 3 } as unknown as FencingSpec)));
    lines.push(`clean ${describe(fencing(
      { name: "db", holder: "bob", op: "write", token: 2, value: "v2" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fencing(
      { name: "db", holder: "alice", op: "acquire" })));
    lines.push(describe(fencing(
      { name: "db", holder: "bob", op: "acquire" })));
    lines.push(attempt("direct-garbage", () =>
      trap<FencingSpec, FencingResult>("fencing", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FencingSpec, FencingResult>("fencing", {
        name: "db", holder: "bob", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-stale-write", () =>
      trap<FencingSpec, FencingResult>("fencing", {
        name: "db", holder: "alice", op: "write", token: 1, value: "stale",
      })));
    lines.push(`clean ${describe(fencing(
      { name: "db", holder: "bob", op: "release", token: 2 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fencing(
      { name: "db", holder: "alice", op: "acquire" })));
    const g = gate({ question: "finish fencing?" });
    lines.push(describe(fencing(
      { name: "db", holder: "bob", op: "acquire" })));
    lines.push(attempt("stale-write", () => fencing(
      { name: "db", holder: "alice", op: "write", token: 1, value: "stale" })));
    const written = fencing(
      { name: "db", holder: "bob", op: "write", token: 2, value: "v2" });
    lines.push(describe(written));
    return { value: `kill:${g.answer}:${describe(written)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
