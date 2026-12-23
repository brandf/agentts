// Semaphore trap test workflow (PM 2026-12-23g
// slice 7). Modes: basic/mock (acquire to full,
// over-acquire refused, release, re-acquire,
// status), hostile (bad holder/action/permits,
// permits drift, duplicate acquire, non-holder
// release, secret name/holder/field, unknown field
// refusals caught by name around clean permits),
// direct-hostile, kill (acquire, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, releases/acquires
// on).
import {
  gate,
  semaphore,
  type SemaphoreResult,
  type SemaphoreSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SemaphoreInput { mode: string; label: string }
export interface SemaphoreOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { available?: number | null };
    return `${label} UNEXPECTED-OK available=${r?.available}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SemaphoreResult): string {
  return `${r.name}:${r.action}:${r.holder}:permits=${r.permits}` +
    `:holders=[${r.holders.join(",")}]:available=${r.available}:status=${r.status}`;
}

export default function run(input: SemaphoreInput): SemaphoreOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(semaphore(
      { name: "gpu", holder: "alice", action: "acquire", permits: 2 })));
    const full = semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 2 });
    lines.push(describe(full));
    lines.push(attempt("over-acquire", () => semaphore(
      { name: "gpu", holder: "carol", action: "acquire", permits: 2 })));
    lines.push(describe(semaphore(
      { name: "gpu", holder: "alice", action: "release" })));
    lines.push(describe(semaphore(
      { name: "gpu", holder: "carol", action: "acquire", permits: 2 })));
    lines.push(describe(semaphore(
      { name: "gpu", holder: "bob", action: "status" })));
    return { value: `${input.mode}:${describe(full)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(semaphore(
      { name: "gpu", holder: "alice", action: "acquire", permits: 2 })));
    lines.push(attempt("bad-holder", () => semaphore(
      { name: "gpu", holder: "../x", action: "acquire", permits: 2 })));
    lines.push(attempt("bad-action", () => semaphore(
      { name: "gpu", holder: "bob", action: "wait" } as unknown as SemaphoreSpec)));
    lines.push(attempt("permits-zero", () => semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 0 })));
    lines.push(attempt("permits-oversized", () => semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 65 })));
    lines.push(attempt("permits-drift", () => semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 3 })));
    lines.push(attempt("duplicate-acquire", () => semaphore(
      { name: "gpu", holder: "alice", action: "acquire", permits: 2 })));
    lines.push(attempt("non-holder-release", () => semaphore(
      { name: "gpu", holder: "carol", action: "release" })));
    lines.push(attempt("release-with-permits", () => semaphore(
      { name: "gpu", holder: "alice", action: "release", permits: 2 })));
    lines.push(attempt("secret-holder", () => semaphore(
      { name: "gpu", holder: "apiKey", action: "acquire", permits: 2 })));
    lines.push(attempt("secret-name", () => semaphore(
      { name: "apiKey", holder: "bob", action: "acquire", permits: 2 })));
    lines.push(attempt("secret-field", () => semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 2,
        password: "y" } as unknown as SemaphoreSpec)));
    lines.push(attempt("unknown-field", () => semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 2,
        retries: 3 } as unknown as SemaphoreSpec)));
    lines.push(`clean ${describe(semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(semaphore(
      { name: "gpu", holder: "alice", action: "acquire", permits: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SemaphoreSpec, SemaphoreResult>("semaphore", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SemaphoreSpec, SemaphoreResult>("semaphore", {
        name: "gpu", holder: "bob", action: "acquire", permits: 1,
        apiToken: "y",
      })));
    lines.push(attempt("direct-over-acquire", () =>
      trap<SemaphoreSpec, SemaphoreResult>("semaphore", {
        name: "gpu", holder: "bob", action: "acquire", permits: 1,
      })));
    lines.push(`clean ${describe(semaphore(
      { name: "gpu", holder: "alice", action: "release" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(semaphore(
      { name: "gpu", holder: "alice", action: "acquire", permits: 1 })));
    const g = gate({ question: "finish semaphore?" });
    lines.push(attempt("over-acquire", () => semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 1 })));
    lines.push(describe(semaphore(
      { name: "gpu", holder: "alice", action: "release" })));
    const next = semaphore(
      { name: "gpu", holder: "bob", action: "acquire", permits: 1 });
    lines.push(describe(next));
    return { value: `kill:${g.answer}:${describe(next)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
