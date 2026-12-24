// Vector-clock trap test workflow (PM
// 2026-12-23i slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  vectorClock,
  type VectorClockResult,
  type VectorClockSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface VectorClockInput { mode: string; label: string }
export interface VectorClockOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: VectorClockResult): string {
  return `${r.name}:${r.op}:${r.status}:node=${r.node}` +
    `:clock=${JSON.stringify(r.clock)}:relation=${r.relation}` +
    `:ticks=${r.ticks}`;
}

export default function run(
  input: VectorClockInput,
): VectorClockOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const first = vectorClock({ name: "causal", op: "tick", node: "ada" });
    lines.push(describe(first));
    lines.push(describe(vectorClock({ name: "causal", op: "tick", node: "ada" })));
    lines.push(describe(vectorClock({ name: "causal", op: "tick", node: "bob" })));
    lines.push(describe(vectorClock({ name: "causal", op: "compare",
      other: { ada: 1, bob: 1 } })));
    lines.push(describe(vectorClock({ name: "causal", op: "compare",
      other: { ada: 3 } })));
    lines.push(describe(vectorClock({ name: "causal", op: "merge",
      clock: { ada: 3, cy: 5 } })));
    lines.push(describe(vectorClock({ name: "causal", op: "status" })));
    return { value: `${input.mode}:${describe(first)}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(vectorClock({ name: "causal", op: "tick", node: "ada" })));
    lines.push(attempt("bad-op", () => vectorClock(
      { name: "causal", op: "peek" } as unknown as VectorClockSpec)));
    lines.push(attempt("bad-node", () => vectorClock(
      { name: "causal", op: "tick", node: "bad node!" })));
    lines.push(attempt("bad-clock-value", () => vectorClock(
      { name: "causal", op: "merge", clock: { ada: -1 } })));
    lines.push(attempt("compare-missing-other", () => vectorClock(
      { name: "causal", op: "compare" })));
    lines.push(attempt("secret-node", () => vectorClock(
      { name: "causal", op: "tick", node: "apiKey" })));
    lines.push(attempt("secret-name", () => vectorClock(
      { name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => vectorClock(
      { name: "causal", op: "status",
        password: "x" } as unknown as VectorClockSpec)));
    lines.push(attempt("unknown-field", () => vectorClock(
      { name: "causal", op: "status",
        retries: 3 } as unknown as VectorClockSpec)));
    lines.push(attempt("node-on-status", () => vectorClock(
      { name: "causal", op: "status", node: "ada" })));
    lines.push(`clean ${describe(vectorClock(
      { name: "causal", op: "tick", node: "bob" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(vectorClock({ name: "causal", op: "tick", node: "ada" })));
    lines.push(attempt("direct-garbage", () =>
      trap<VectorClockSpec, VectorClockResult>("vectorClock", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<VectorClockSpec, VectorClockResult>("vectorClock", {
        name: "causal", op: "status", apiToken: "y",
      })));
    lines.push(attempt("direct-bad-clock", () =>
      trap<VectorClockSpec, VectorClockResult>("vectorClock", {
        name: "causal", op: "merge", clock: { ada: 1.5 },
      })));
    lines.push(`clean ${describe(vectorClock(
      { name: "causal", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(vectorClock({ name: "causal", op: "tick", node: "ada" })));
    const g = gate({ question: "finish vector-clock?" });
    lines.push(describe(vectorClock({ name: "causal", op: "tick", node: "bob" })));
    const status = vectorClock({ name: "causal", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
