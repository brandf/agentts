// a-star-planner trap test workflow (PM
// 2026-12-23n slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  aStarPlanner,
  type AStarPlannerResult,
  type AStarPlannerSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AStarPlannerInput { mode: string; label: string }
export interface AStarPlannerOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AStarPlannerResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: AStarPlannerInput,
): AStarPlannerOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=4", "a=3", "b=1", "g=0"], start: "s", goal: "g" })));
    lines.push(describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=3", "a=2", "b=0", "g=0"], start: "s", goal: "b" })));
    lines.push(describe(aStarPlanner({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=4", "a=3", "b=1", "g=0"], start: "s", goal: "g" })));
    lines.push(attempt("bad-op", () => aStarPlanner({ name: "shared", op: "peek" } as unknown as AStarPlannerSpec)));
    lines.push(attempt("inadmissible", () => aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "a>g:5"], heuristic: ["s=99", "a=3", "g=0"], start: "s", goal: "g" })));
    lines.push(attempt("unreachable", () => aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "x>z:1"], start: "s", goal: "z" })));
    lines.push(attempt("unknown-start", () => aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1"], start: "q", goal: "a" })));
    lines.push(attempt("duplicate-edge", () => aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>a:2"], start: "s", goal: "a" })));
    lines.push(attempt("self-edge", () => aStarPlanner({ name: "shared", op: "plan", edges: ["s>s:1", "s>a:1"], start: "s", goal: "a" })));
    lines.push(attempt("bad-edge", () => aStarPlanner({ name: "shared", op: "plan", edges: ["s-a"], start: "s", goal: "a" })));
    lines.push(attempt("edges-on-status", () => aStarPlanner({ name: "shared", op: "status", edges: ["s>a:1"] })));
    lines.push(attempt("secret-name", () => aStarPlanner({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => aStarPlanner({ name: "shared", op: "status", password: "x" } as unknown as AStarPlannerSpec)));
    lines.push(attempt("unknown-field", () => aStarPlanner({ name: "shared", op: "status", retries: 3 } as unknown as AStarPlannerSpec)));
    lines.push(`clean ${describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=3", "a=2", "b=0", "g=0"], start: "s", goal: "b" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=4", "a=3", "b=1", "g=0"], start: "s", goal: "g" })));
    lines.push(attempt("direct-garbage", () =>
      trap<AStarPlannerSpec, AStarPlannerResult>("aStarPlanner", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AStarPlannerSpec, AStarPlannerResult>("aStarPlanner", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-edges-garbage", () =>
      trap<AStarPlannerSpec, AStarPlannerResult>("aStarPlanner", { name: "shared", op: "plan", edges: "s>a:1", start: "s", goal: "a" })));
    lines.push(`clean ${describe(aStarPlanner({ name: "shared", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=4", "a=3", "b=1", "g=0"], start: "s", goal: "g" })));
    const g = gate({ question: "finish a-star-planner?" });
    lines.push(describe(aStarPlanner({ name: "shared", op: "plan", edges: ["s>a:1", "s>b:4", "a>b:2", "a>g:5", "b>g:1", "s>g:10"], heuristic: ["s=3", "a=2", "b=0", "g=0"], start: "s", goal: "b" })));
    const status = aStarPlanner({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
