// Window-counter trap test workflow (PM 2026-12-23g
// slice 6). Modes: basic/mock (fixed counts,
// over-limit named, fixed expiry, sliding expiry,
// status), hostile (bad op/mode/limit/windowMs/
// amount, config drift, secret name/field, unknown
// field refusals caught by name around clean hits),
// direct-hostile, kill (hit, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, counts on).
import {
  gate,
  sleep,
  windowCounter,
  type WindowCounterResult,
  type WindowCounterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WindowCounterInput { mode: string; label: string }
export interface WindowCounterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { allowed?: boolean };
    return `${label} UNEXPECTED-OK allowed=${r?.allowed}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WindowCounterResult): string {
  return `${r.name}:${r.op}:${r.mode}:count=${r.count}/${r.limit}` +
    `:remaining=${r.remaining}:allowed=${r.allowed}:reason=${r.reason}` +
    `:amount=${r.amount}`;
}

export default function run(input: WindowCounterInput): WindowCounterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(windowCounter(
      { name: "api", limit: 3, windowMs: 60_000 })));
    lines.push(describe(windowCounter(
      { name: "api", limit: 3, windowMs: 60_000, amount: 2 })));
    const over = windowCounter({ name: "api", limit: 3, windowMs: 60_000 });
    lines.push(describe(over));
    lines.push(describe(windowCounter(
      { name: "api", op: "status", limit: 3, windowMs: 60_000 })));
    lines.push(describe(windowCounter(
      { name: "fast-fixed", limit: 1, windowMs: 100 })));
    lines.push(describe(windowCounter(
      { name: "fast-fixed", limit: 1, windowMs: 100 })));
    sleep({ ms: 100 });
    lines.push(describe(windowCounter(
      { name: "fast-fixed", limit: 1, windowMs: 100 })));
    lines.push(describe(windowCounter(
      { name: "fast-sliding", limit: 2, windowMs: 100, mode: "sliding" })));
    lines.push(describe(windowCounter(
      { name: "fast-sliding", limit: 2, windowMs: 100, mode: "sliding" })));
    lines.push(describe(windowCounter(
      { name: "fast-sliding", limit: 2, windowMs: 100, mode: "sliding" })));
    sleep({ ms: 100 });
    lines.push(describe(windowCounter(
      { name: "fast-sliding", limit: 2, windowMs: 100, mode: "sliding" })));
    return { value: `${input.mode}:${describe(over)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(windowCounter(
      { name: "api", limit: 3, windowMs: 60_000 })));
    lines.push(attempt("bad-op", () => windowCounter(
      { name: "api", op: "reset", limit: 3, windowMs: 60_000 } as unknown as WindowCounterSpec)));
    lines.push(attempt("bad-mode", () => windowCounter(
      { name: "api", limit: 3, windowMs: 60_000, mode: "leaky" } as unknown as WindowCounterSpec)));
    lines.push(attempt("limit-zero", () => windowCounter(
      { name: "api", limit: 0, windowMs: 60_000 })));
    lines.push(attempt("window-too-small", () => windowCounter(
      { name: "api", limit: 3, windowMs: 10 })));
    lines.push(attempt("amount-zero", () => windowCounter(
      { name: "api", limit: 3, windowMs: 60_000, amount: 0 })));
    lines.push(attempt("amount-over-limit", () => windowCounter(
      { name: "api", limit: 3, windowMs: 60_000, amount: 4 })));
    lines.push(attempt("config-drift", () => windowCounter(
      { name: "api", limit: 5, windowMs: 60_000 })));
    lines.push(attempt("secret-name", () => windowCounter(
      { name: "apiKey", limit: 3, windowMs: 60_000 })));
    lines.push(attempt("secret-field", () => windowCounter(
      { name: "api", limit: 3, windowMs: 60_000,
        password: "y" } as unknown as WindowCounterSpec)));
    lines.push(attempt("unknown-field", () => windowCounter(
      { name: "api", limit: 3, windowMs: 60_000,
        retries: 3 } as unknown as WindowCounterSpec)));
    lines.push(`clean ${describe(windowCounter(
      { name: "api", limit: 3, windowMs: 60_000 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(windowCounter(
      { name: "api", limit: 2, windowMs: 60_000 })));
    lines.push(attempt("direct-garbage", () =>
      trap<WindowCounterSpec, WindowCounterResult>("windowCounter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WindowCounterSpec, WindowCounterResult>("windowCounter", {
        name: "api", limit: 2, windowMs: 60_000, apiToken: "y",
      })));
    lines.push(attempt("direct-drift", () =>
      trap<WindowCounterSpec, WindowCounterResult>("windowCounter", {
        name: "api", limit: 9, windowMs: 60_000,
      })));
    lines.push(`clean ${describe(windowCounter(
      { name: "api", limit: 2, windowMs: 60_000 }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(windowCounter(
      { name: "api", limit: 2, windowMs: 60_000 })));
    const g = gate({ question: "finish window-counter?" });
    const second = windowCounter({ name: "api", limit: 2, windowMs: 60_000 });
    lines.push(describe(second));
    const over = windowCounter({ name: "api", limit: 2, windowMs: 60_000 });
    lines.push(describe(over));
    return { value: `kill:${g.answer}:${describe(second)}:${describe(over)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
