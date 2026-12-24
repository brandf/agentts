// max-flow trap test workflow (PM
// 2026-12-23r slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  maxFlow,
  type MaxFlowResult,
  type MaxFlowSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MaxFlowInput { mode: string; label: string }
export interface MaxFlowOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MaxFlowResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:flows=${r.flows.join(";") || "-"}`;
}

export default function run(
  input: MaxFlowInput,
): MaxFlowOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 10 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "b", capacity: 8 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "a", to: "b", capacity: 2 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "a", to: "t", capacity: 6 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "b", to: "t", capacity: 9 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "flow", source: "s", sink: "t" })));
    lines.push(describe(maxFlow({ name: "pipe", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 3 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "a", to: "t", capacity: 2 })));
    lines.push(attempt("bad-op", () => maxFlow({ name: "pipe", op: "peek" } as unknown as MaxFlowSpec)));
    lines.push(attempt("self-edge", () => maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "s", capacity: 1 })));
    lines.push(attempt("duplicate-edge", () => maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 9 })));
    lines.push(attempt("unknown-sink", () => maxFlow({ name: "pipe", op: "flow", source: "s", sink: "zz" })));
    lines.push(attempt("same-source-sink", () => maxFlow({ name: "pipe", op: "flow", source: "s", sink: "s" })));
    lines.push(attempt("capacity-on-flow", () => maxFlow({ name: "pipe", op: "flow", source: "s", sink: "t", capacity: 1 })));
    lines.push(attempt("bad-capacity", () => maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "t", capacity: 0 })));
    lines.push(attempt("secret-name", () => maxFlow({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => maxFlow({ name: "pipe", op: "status", password: "x" } as unknown as MaxFlowSpec)));
    lines.push(attempt("unknown-field", () => maxFlow({ name: "pipe", op: "status", retries: 3 } as unknown as MaxFlowSpec)));
    lines.push(`clean ${describe(maxFlow({ name: "pipe", op: "flow", source: "s", sink: "t" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "t", capacity: 4 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MaxFlowSpec, MaxFlowResult>("maxFlow", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MaxFlowSpec, MaxFlowResult>("maxFlow", { name: "pipe", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-capacity-garbage", () =>
      trap<MaxFlowSpec, MaxFlowResult>("maxFlow", { name: "pipe", op: "add-edge", from: "t", to: "s", capacity: "wide" })));
    lines.push(`clean ${describe(maxFlow({ name: "pipe", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "a", capacity: 5 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "a", to: "t", capacity: 3 })));
    lines.push(describe(maxFlow({ name: "pipe", op: "add-edge", from: "s", to: "t", capacity: 2 })));
    const g = gate({ question: "finish max-flow?" });
    const status = maxFlow({ name: "pipe", op: "flow", source: "s", sink: "t" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
