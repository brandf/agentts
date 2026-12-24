// prim-mst trap test workflow (PM
// 2026-12-23u slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  primMst,
  type PrimMstResult,
  type PrimMstSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PrimMstInput { mode: string; label: string }
export interface PrimMstOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PrimMstResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:trees=${r.trees.join(";") || "-"}`;
}

export default function run(
  input: PrimMstInput,
): PrimMstOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "b", to: "c", weight: 2 })));
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "a", to: "c", weight: 4 })));
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "c", to: "d", weight: 1 })));
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "b", to: "d", weight: 5 })));
    lines.push(describe(primMst({ name: "net", op: "tree" })));
    lines.push(describe(primMst({ name: "net", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "b", to: "c", weight: 2 })));
    lines.push(describe(primMst({ name: "disc", op: "add-edge", from: "x", to: "y", weight: 1 })));
    lines.push(describe(primMst({ name: "disc", op: "add-edge", from: "p", to: "q", weight: 1 })));
    lines.push(attempt("bad-op", () => primMst({ name: "net", op: "peek" } as unknown as PrimMstSpec)));
    lines.push(attempt("self-edge", () => primMst({ name: "net", op: "add-edge", from: "a", to: "a", weight: 1 })));
    lines.push(attempt("duplicate-edge", () => primMst({ name: "net", op: "add-edge", from: "b", to: "a", weight: 9 })));
    lines.push(attempt("disconnected", () => primMst({ name: "disc", op: "tree" })));
    lines.push(attempt("tree-empty", () => primMst({ name: "fresh", op: "tree" })));
    lines.push(attempt("bad-weight", () => primMst({ name: "net", op: "add-edge", from: "a", to: "c", weight: 0 })));
    lines.push(attempt("from-on-tree", () => primMst({ name: "net", op: "tree", from: "a" })));
    lines.push(attempt("secret-name", () => primMst({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => primMst({ name: "net", op: "status", password: "x" } as unknown as PrimMstSpec)));
    lines.push(attempt("unknown-field", () => primMst({ name: "net", op: "status", retries: 3 } as unknown as PrimMstSpec)));
    lines.push(`clean ${describe(primMst({ name: "net", op: "tree" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PrimMstSpec, PrimMstResult>("primMst", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PrimMstSpec, PrimMstResult>("primMst", { name: "net", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-weight", () =>
      trap<PrimMstSpec, PrimMstResult>("primMst", { name: "net", op: "add-edge", from: "a", to: "c", weight: "heavy" })));
    lines.push(`clean ${describe(primMst({ name: "net", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(describe(primMst({ name: "net", op: "add-edge", from: "b", to: "c", weight: 2 })));
    const g = gate({ question: "finish prim-mst?" });
    const status = primMst({ name: "net", op: "tree" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
