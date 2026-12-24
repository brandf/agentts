// lamport-clock trap test workflow (PM
// 2026-12-24c slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lamportClock,
  type LamportClockResult,
  type LamportClockSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LamportClockInput { mode: string; label: string }
export interface LamportClockOut { value: string; lines: string[] }

const EVENTS = ["local:a", "send:a>b:m1", "local:b", "receive:b:m1",
  "send:b>c:m2", "receive:c:m2", "local:c", "send:c>a:m3", "receive:a:m3"];

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LamportClockResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LamportClockInput,
): LamportClockOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lamportClock({ name: "main", op: "configure", nodes: ["a", "b", "c"] })));
    lines.push(describe(lamportClock({ name: "main", op: "query", events: EVENTS })));
    lines.push(describe(lamportClock({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lamportClock({ name: "main", op: "configure", nodes: ["a", "b", "c"] })));
    lines.push(attempt("bad-op", () => lamportClock({ name: "main", op: "peek" } as unknown as LamportClockSpec)));
    lines.push(attempt("reconfigure", () => lamportClock({ name: "main", op: "configure", nodes: ["a", "b"] })));
    lines.push(attempt("query-before-configure", () => lamportClock({ name: "fresh", op: "query", events: ["local:a"] })));
    lines.push(attempt("bad-nodes", () => lamportClock({ name: "other", op: "configure", nodes: ["a"] })));
    lines.push(attempt("duplicate-nodes", () => lamportClock({ name: "other", op: "configure", nodes: ["a", "a"] })));
    lines.push(attempt("unknown-node", () => lamportClock({ name: "main", op: "query", events: ["local:z"] })));
    lines.push(attempt("receive-without-send", () => lamportClock({ name: "main", op: "query", events: ["receive:b:m9"] })));
    lines.push(attempt("duplicate-message", () => lamportClock({ name: "main", op: "query", events: ["send:a>b:m1", "send:a>c:m1"] })));
    lines.push(attempt("bad-event", () => lamportClock({ name: "main", op: "query", events: ["tick:a"] })));
    lines.push(attempt("nodes-on-query", () => lamportClock({ name: "main", op: "query", nodes: ["a", "b"], events: ["local:a"] })));
    lines.push(attempt("secret-name", () => lamportClock({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lamportClock({ name: "main", op: "status", password: "x" } as unknown as LamportClockSpec)));
    lines.push(attempt("unknown-field", () => lamportClock({ name: "main", op: "status", retries: 3 } as unknown as LamportClockSpec)));
    lines.push(`clean ${describe(lamportClock({ name: "main", op: "query", events: EVENTS }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lamportClock({ name: "main", op: "configure", nodes: ["a", "b", "c"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LamportClockSpec, LamportClockResult>("lamportClock", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LamportClockSpec, LamportClockResult>("lamportClock", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-unknown-node", () =>
      trap<LamportClockSpec, LamportClockResult>("lamportClock", { name: "main", op: "query", events: ["local:z"] })));
    lines.push(`clean ${describe(lamportClock({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lamportClock({ name: "main", op: "configure", nodes: ["a", "b", "c"] })));
    const g = gate({ question: "finish lamport-clock?" });
    const status = lamportClock({ name: "main", op: "query", events: EVENTS });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
