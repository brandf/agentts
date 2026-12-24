// singleflight trap test workflow (PM
// 2026-12-23o slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  singleflight,
  type SingleflightResult,
  type SingleflightSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SingleflightInput { mode: string; label: string }
export interface SingleflightOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SingleflightResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:flights=${r.flights.join(";") || "-"}:completed=${r.completed.join(";") || "-"}`;
}

export default function run(
  input: SingleflightInput,
): SingleflightOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "ann" })));
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "bob" })));
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "cid" })));
    lines.push(describe(singleflight({ name: "shared", op: "status", call: "fetch" })));
    lines.push(describe(singleflight({ name: "shared", op: "complete", call: "fetch", caller: "ann", result: "ready" })));
    lines.push(describe(singleflight({ name: "shared", op: "status", call: "fetch" })));
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "bob" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "ann" })));
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "bob" })));
    lines.push(attempt("bad-op", () => singleflight({ name: "shared", op: "peek" } as unknown as SingleflightSpec)));
    lines.push(attempt("duplicate-leader", () => singleflight({ name: "shared", op: "begin", call: "fetch", caller: "ann" })));
    lines.push(attempt("duplicate-waiter", () => singleflight({ name: "shared", op: "begin", call: "fetch", caller: "bob" })));
    lines.push(attempt("complete-without-begin", () => singleflight({ name: "shared", op: "complete", call: "ghost", caller: "ann", result: "ready" })));
    lines.push(attempt("complete-by-waiter", () => singleflight({ name: "shared", op: "complete", call: "fetch", caller: "bob", result: "ready" })));
    lines.push(attempt("unknown-call", () => singleflight({ name: "shared", op: "status", call: "ghost" })));
    lines.push(attempt("result-on-begin", () => singleflight({ name: "shared", op: "begin", call: "load", caller: "ann", result: "ready" })));
    lines.push(attempt("secret-name", () => singleflight({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => singleflight({ name: "shared", op: "status", password: "x" } as unknown as SingleflightSpec)));
    lines.push(attempt("unknown-field", () => singleflight({ name: "shared", op: "status", retries: 3 } as unknown as SingleflightSpec)));
    lines.push(`clean ${describe(singleflight({ name: "shared", op: "complete", call: "fetch", caller: "ann", result: "ready" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "ann" })));
    lines.push(attempt("direct-garbage", () =>
      trap<SingleflightSpec, SingleflightResult>("singleflight", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SingleflightSpec, SingleflightResult>("singleflight", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-caller-garbage", () =>
      trap<SingleflightSpec, SingleflightResult>("singleflight", { name: "shared", op: "begin", call: "load", caller: 7 })));
    lines.push(`clean ${describe(singleflight({ name: "shared", op: "status", call: "fetch" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "ann" })));
    const g = gate({ question: "finish singleflight?" });
    lines.push(describe(singleflight({ name: "shared", op: "begin", call: "fetch", caller: "bob" })));
    const status = singleflight({ name: "shared", op: "complete", call: "fetch", caller: "ann", result: "ready" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
