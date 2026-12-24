// dijkstra trap test workflow (PM
// 2026-12-23q slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dijkstra,
  type DijkstraResult,
  type DijkstraSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DijkstraInput { mode: string; label: string }
export interface DijkstraOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DijkstraResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:routes=${r.routes.join(";") || "-"}`;
}

export default function run(
  input: DijkstraInput,
): DijkstraOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "b", to: "d", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "c", weight: 1 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "c", to: "d", weight: 5 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "d", weight: 10 })));
    lines.push(describe(dijkstra({ name: "route", op: "route", source: "a", target: "d" })));
    lines.push(describe(dijkstra({ name: "route", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "b", to: "d", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "c", weight: 1 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "c", to: "d", weight: 5 })));
    lines.push(attempt("bad-op", () => dijkstra({ name: "route", op: "peek" } as unknown as DijkstraSpec)));
    lines.push(attempt("self-edge", () => dijkstra({ name: "route", op: "add-edge", from: "a", to: "a", weight: 1 })));
    lines.push(attempt("duplicate-edge", () => dijkstra({ name: "route", op: "add-edge", from: "a", to: "b", weight: 9 })));
    lines.push(attempt("negative-weight", () => dijkstra({ name: "route", op: "add-edge", from: "a", to: "z", weight: -1 })));
    lines.push(attempt("unknown-source", () => dijkstra({ name: "route", op: "route", source: "x", target: "d" })));
    lines.push(attempt("unreachable", () => dijkstra({ name: "route", op: "route", source: "d", target: "a" })));
    lines.push(attempt("weight-on-route", () => dijkstra({ name: "route", op: "route", source: "a", target: "d", weight: 3 })));
    lines.push(attempt("secret-name", () => dijkstra({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dijkstra({ name: "route", op: "status", password: "x" } as unknown as DijkstraSpec)));
    lines.push(attempt("unknown-field", () => dijkstra({ name: "route", op: "status", retries: 3 } as unknown as DijkstraSpec)));
    lines.push(`clean ${describe(dijkstra({ name: "route", op: "route", source: "a", target: "d" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "b", to: "d", weight: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<DijkstraSpec, DijkstraResult>("dijkstra", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DijkstraSpec, DijkstraResult>("dijkstra", { name: "route", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-weight-garbage", () =>
      trap<DijkstraSpec, DijkstraResult>("dijkstra", { name: "route", op: "add-edge", from: "a", to: "d", weight: "x" })));
    lines.push(`clean ${describe(dijkstra({ name: "route", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "b", to: "d", weight: 2 })));
    lines.push(describe(dijkstra({ name: "route", op: "add-edge", from: "a", to: "d", weight: 10 })));
    const g = gate({ question: "finish dijkstra?" });
    const status = dijkstra({ name: "route", op: "route", source: "a", target: "d" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
