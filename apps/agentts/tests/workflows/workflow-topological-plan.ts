// topological-plan trap test workflow (PM
// 2026-12-23n slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  topologicalPlan,
  type TopologicalPlanResult,
  type TopologicalPlanSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TopologicalPlanInput { mode: string; label: string }
export interface TopologicalPlanOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TopologicalPlanResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(",") || "-"}`;
}

export default function run(
  input: TopologicalPlanInput,
): TopologicalPlanOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "fetch", to: "build" })));
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "build", to: "test" })));
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "build", to: "package" })));
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "lint", to: "test" })));
    lines.push(describe(topologicalPlan({ name: "shared", op: "plan" })));
    lines.push(describe(topologicalPlan({ name: "shared", op: "status", node: "test" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "fetch", to: "build" })));
    lines.push(attempt("bad-op", () => topologicalPlan({ name: "shared", op: "peek" } as unknown as TopologicalPlanSpec)));
    lines.push(attempt("cycle", () => topologicalPlan({ name: "shared", op: "addEdge", from: "build", to: "fetch" })));
    lines.push(attempt("self-edge", () => topologicalPlan({ name: "shared", op: "addEdge", from: "fetch", to: "fetch" })));
    lines.push(attempt("duplicate-edge", () => topologicalPlan({ name: "shared", op: "addEdge", from: "fetch", to: "build" })));
    lines.push(attempt("unknown-node", () => topologicalPlan({ name: "shared", op: "status", node: "ghost" })));
    lines.push(attempt("from-on-plan", () => topologicalPlan({ name: "shared", op: "plan", from: "fetch" })));
    lines.push(attempt("secret-name", () => topologicalPlan({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => topologicalPlan({ name: "shared", op: "status", password: "x" } as unknown as TopologicalPlanSpec)));
    lines.push(attempt("unknown-field", () => topologicalPlan({ name: "shared", op: "status", retries: 3 } as unknown as TopologicalPlanSpec)));
    lines.push(`clean ${describe(topologicalPlan({ name: "shared", op: "addEdge", from: "build", to: "test" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "fetch", to: "build" })));
    lines.push(attempt("direct-garbage", () =>
      trap<TopologicalPlanSpec, TopologicalPlanResult>("topologicalPlan", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TopologicalPlanSpec, TopologicalPlanResult>("topologicalPlan", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-from-garbage", () =>
      trap<TopologicalPlanSpec, TopologicalPlanResult>("topologicalPlan", { name: "shared", op: "addEdge", from: 7, to: "build" })));
    lines.push(`clean ${describe(topologicalPlan({ name: "shared", op: "plan" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "fetch", to: "build" })));
    const g = gate({ question: "finish topological-plan?" });
    lines.push(describe(topologicalPlan({ name: "shared", op: "addEdge", from: "build", to: "test" })));
    const status = topologicalPlan({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
