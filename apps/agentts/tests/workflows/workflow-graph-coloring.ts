// graph-coloring trap test workflow (PM
// 2026-12-23t slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  graphColoring,
  type GraphColoringResult,
  type GraphColoringSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GraphColoringInput { mode: string; label: string }
export interface GraphColoringOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GraphColoringResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:colorings=${r.colorings.join(";") || "-"}`;
}

export default function run(
  input: GraphColoringInput,
): GraphColoringOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "b", to: "c" })));
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "a", to: "c" })));
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "c", to: "d" })));
    lines.push(describe(graphColoring({ name: "slots", op: "color" })));
    lines.push(describe(graphColoring({ name: "slots", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "b", to: "c" })));
    lines.push(attempt("bad-op", () => graphColoring({ name: "slots", op: "peek" } as unknown as GraphColoringSpec)));
    lines.push(attempt("self-edge", () => graphColoring({ name: "slots", op: "add-edge", from: "a", to: "a" })));
    lines.push(attempt("duplicate-edge", () => graphColoring({ name: "slots", op: "add-edge", from: "b", to: "a" })));
    lines.push(attempt("color-empty", () => graphColoring({ name: "fresh", op: "color" })));
    lines.push(attempt("bad-from", () => graphColoring({ name: "slots", op: "add-edge", from: 7, to: "c" } as unknown as GraphColoringSpec)));
    lines.push(attempt("from-on-color", () => graphColoring({ name: "slots", op: "color", from: "a" })));
    lines.push(attempt("secret-name", () => graphColoring({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => graphColoring({ name: "slots", op: "status", password: "x" } as unknown as GraphColoringSpec)));
    lines.push(attempt("unknown-field", () => graphColoring({ name: "slots", op: "status", retries: 3 } as unknown as GraphColoringSpec)));
    lines.push(`clean ${describe(graphColoring({ name: "slots", op: "color" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "a", to: "b" })));
    lines.push(attempt("direct-garbage", () =>
      trap<GraphColoringSpec, GraphColoringResult>("graphColoring", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GraphColoringSpec, GraphColoringResult>("graphColoring", { name: "slots", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-from-garbage", () =>
      trap<GraphColoringSpec, GraphColoringResult>("graphColoring", { name: "slots", op: "add-edge", from: 7, to: "c" })));
    lines.push(`clean ${describe(graphColoring({ name: "slots", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(graphColoring({ name: "slots", op: "add-edge", from: "b", to: "c" })));
    const g = gate({ question: "finish graph-coloring?" });
    const status = graphColoring({ name: "slots", op: "color" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
