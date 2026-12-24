// floyd-warshall trap test workflow (PM
// 2026-12-23s slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  floydWarshall,
  type FloydWarshallResult,
  type FloydWarshallSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FloydWarshallInput { mode: string; label: string }
export interface FloydWarshallOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FloydWarshallResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:routes=${r.routes.join(";") || "-"}`;
}

export default function run(
  input: FloydWarshallInput,
): FloydWarshallOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "b", weight: 3 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "b", to: "c", weight: 2 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "c", weight: 10 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "c", to: "d", weight: 1 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "b", to: "d", weight: 7 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "all-pairs" })));
    lines.push(describe(floydWarshall({ name: "routes", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "b", to: "c", weight: 2 })));
    lines.push(describe(floydWarshall({ name: "neg", op: "add-edge", from: "x", to: "y", weight: 1 })));
    lines.push(describe(floydWarshall({ name: "neg", op: "add-edge", from: "y", to: "x", weight: -3 })));
    lines.push(attempt("bad-op", () => floydWarshall({ name: "routes", op: "peek" } as unknown as FloydWarshallSpec)));
    lines.push(attempt("self-edge", () => floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "a", weight: 1 })));
    lines.push(attempt("duplicate-edge", () => floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "b", weight: 9 })));
    lines.push(attempt("all-pairs-empty", () => floydWarshall({ name: "fresh", op: "all-pairs" })));
    lines.push(attempt("negative-cycle", () => floydWarshall({ name: "neg", op: "all-pairs" })));
    lines.push(attempt("unknown-node", () => floydWarshall({ name: "routes", op: "all-pairs", from: "a", to: "zz" })));
    lines.push(attempt("weight-on-status", () => floydWarshall({ name: "routes", op: "status", weight: 1 })));
    lines.push(attempt("bad-weight", () => floydWarshall({ name: "routes", op: "add-edge", from: "c", to: "a", weight: 1.5 })));
    lines.push(attempt("secret-name", () => floydWarshall({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => floydWarshall({ name: "routes", op: "status", password: "x" } as unknown as FloydWarshallSpec)));
    lines.push(attempt("unknown-field", () => floydWarshall({ name: "routes", op: "status", retries: 3 } as unknown as FloydWarshallSpec)));
    lines.push(`clean ${describe(floydWarshall({ name: "routes", op: "all-pairs", from: "a", to: "c" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "b", weight: 7 })));
    lines.push(attempt("direct-garbage", () =>
      trap<FloydWarshallSpec, FloydWarshallResult>("floydWarshall", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FloydWarshallSpec, FloydWarshallResult>("floydWarshall", { name: "routes", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-weight-garbage", () =>
      trap<FloydWarshallSpec, FloydWarshallResult>("floydWarshall", { name: "routes", op: "add-edge", from: "b", to: "c", weight: "cheap" })));
    lines.push(`clean ${describe(floydWarshall({ name: "routes", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(floydWarshall({ name: "routes", op: "add-edge", from: "b", to: "c", weight: 3 })));
    const g = gate({ question: "finish floyd-warshall?" });
    const status = floydWarshall({ name: "routes", op: "all-pairs", from: "a", to: "c" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
