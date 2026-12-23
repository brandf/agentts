// Debounce trap test workflow (PM 2026-12-23h
// slice 3). Modes: basic/mock (burst coalesces,
// quiet flush, max-wait flush under steady pushes,
// late push auto-flushes prior burst, forced
// flush), hostile (bad op, push without value, bad
// bounds, config drift, early/empty flush, fields
// on wrong op, secret name/field, unknown field
// refusals caught by name around a clean burst),
// direct-hostile, kill (push, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, burst on).
import {
  debounce,
  gate,
  sleep,
  type DebounceResult,
  type DebounceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DebounceInput { mode: string; label: string }
export interface DebounceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DebounceResult): string {
  return `${r.name}:${r.op}:${r.status}:burst=${r.burst}` +
    `:pending=${r.pending}:values=[${r.values.join(",")}]` +
    `:flushed=[${r.flushedValues.join(",")}]:reason=${r.reason}`;
}
function push(value: string): DebounceResult {
  return debounce({ name: "keys", op: "push", value,
    quietMs: 1000, maxWaitMs: 5000 });
}

export default function run(input: DebounceInput): DebounceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(push("a")));
    lines.push(describe(push("b")));
    sleep({ ms: 1000 });
    lines.push(describe(debounce({ name: "keys", op: "status" })));
    const quiet = debounce({ name: "keys", op: "flush" });
    lines.push(describe(quiet));
    for (let i = 0; i < 10; i++) {
      push(`c${i}`);
      if (i < 9) sleep({ ms: 500 });
    }
    sleep({ ms: 500 });
    lines.push(describe(debounce({ name: "keys", op: "flush" })));
    lines.push(describe(push("x")));
    sleep({ ms: 1000 });
    lines.push(describe(push("y")));
    lines.push(describe(debounce(
      { name: "keys", op: "flush", force: true })));
    return { value: `${input.mode}:${describe(quiet)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(push("a")));
    lines.push(attempt("bad-op", () => debounce(
      { name: "keys", op: "peek" } as unknown as DebounceSpec)));
    lines.push(attempt("push-no-value", () => debounce(
      { name: "keys", op: "push" })));
    lines.push(attempt("quiet-zero", () => debounce(
      { name: "other", op: "push", value: "a",
        quietMs: 0, maxWaitMs: 5000 })));
    lines.push(attempt("maxwait-under-quiet", () => debounce(
      { name: "other", op: "push", value: "a",
        quietMs: 2000, maxWaitMs: 1000 })));
    lines.push(attempt("config-drift", () => debounce(
      { name: "keys", op: "push", value: "b",
        quietMs: 2000, maxWaitMs: 5000 })));
    lines.push(attempt("flush-early", () => debounce(
      { name: "keys", op: "flush" })));
    lines.push(attempt("force-on-push", () => debounce(
      { name: "keys", op: "push", value: "b", force: true })));
    lines.push(attempt("value-on-flush", () => debounce(
      { name: "keys", op: "flush", value: "b" })));
    lines.push(attempt("flush-nothing", () => debounce(
      { name: "other", op: "flush" })));
    lines.push(attempt("secret-name", () => debounce(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => debounce(
      { name: "keys", op: "status",
        password: "y" } as unknown as DebounceSpec)));
    lines.push(attempt("unknown-field", () => debounce(
      { name: "keys", op: "status",
        retries: 3 } as unknown as DebounceSpec)));
    sleep({ ms: 1000 });
    lines.push(`clean ${describe(debounce({ name: "keys", op: "flush" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(push("a")));
    lines.push(attempt("direct-garbage", () =>
      trap<DebounceSpec, DebounceResult>("debounce", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DebounceSpec, DebounceResult>("debounce", {
        name: "keys", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-drift", () =>
      trap<DebounceSpec, DebounceResult>("debounce", {
        name: "keys", op: "push", value: "b",
        quietMs: 2000, maxWaitMs: 5000,
      })));
    lines.push(`clean ${describe(debounce(
      { name: "keys", op: "flush", force: true }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(push("a")));
    const g = gate({ question: "finish debounce?" });
    lines.push(describe(push("b")));
    sleep({ ms: 1000 });
    const flushed = debounce({ name: "keys", op: "flush" });
    lines.push(describe(flushed));
    return { value: `kill:${g.answer}:${describe(flushed)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
