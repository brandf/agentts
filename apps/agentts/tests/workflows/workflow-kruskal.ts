// kruskal trap test workflow (PM
// 2026-12-23p slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kruskal,
  type KruskalResult,
  type KruskalSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KruskalInput { mode: string; label: string }
export interface KruskalOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KruskalResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:tree=${r.tree.join(";") || "-"}`;
}

export default function run(
  input: KruskalInput,
): KruskalOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "b", to: "c", weight: 2 })));
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "a", to: "c", weight: 4 })));
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "c", to: "d", weight: 1 })));
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "b", to: "d", weight: 5 })));
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "d", to: "e", weight: 3 })));
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "c", to: "e", weight: 6 })));
    lines.push(describe(kruskal({ name: "net", op: "span" })));
    lines.push(describe(kruskal({ name: "net", op: "status", node: "c" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(describe(kruskal({ name: "split", op: "add-edge", from: "x", to: "y", weight: 1 })));
    lines.push(describe(kruskal({ name: "split", op: "add-edge", from: "p", to: "q", weight: 1 })));
    lines.push(attempt("bad-op", () => kruskal({ name: "net", op: "peek" } as unknown as KruskalSpec)));
    lines.push(attempt("self-edge", () => kruskal({ name: "net", op: "add-edge", from: "a", to: "a", weight: 1 })));
    lines.push(attempt("duplicate-edge", () => kruskal({ name: "net", op: "add-edge", from: "b", to: "a", weight: 2 })));
    lines.push(attempt("zero-weight", () => kruskal({ name: "net", op: "add-edge", from: "a", to: "c", weight: 0 })));
    lines.push(attempt("disconnected", () => kruskal({ name: "split", op: "span" })));
    lines.push(attempt("unknown-node", () => kruskal({ name: "net", op: "status", node: "ghost" })));
    lines.push(attempt("weight-on-span", () => kruskal({ name: "net", op: "span", weight: 3 })));
    lines.push(attempt("secret-name", () => kruskal({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kruskal({ name: "net", op: "status", password: "x" } as unknown as KruskalSpec)));
    lines.push(attempt("unknown-field", () => kruskal({ name: "net", op: "status", retries: 3 } as unknown as KruskalSpec)));
    lines.push(`clean ${describe(kruskal({ name: "net", op: "span" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<KruskalSpec, KruskalResult>("kruskal", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KruskalSpec, KruskalResult>("kruskal", { name: "net", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-weight-garbage", () =>
      trap<KruskalSpec, KruskalResult>("kruskal", { name: "net", op: "add-edge", from: "a", to: "c", weight: "x" })));
    lines.push(`clean ${describe(kruskal({ name: "net", op: "status", node: "a" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "a", to: "b", weight: 1 })));
    const g = gate({ question: "finish kruskal?" });
    lines.push(describe(kruskal({ name: "net", op: "add-edge", from: "b", to: "c", weight: 2 })));
    const status = kruskal({ name: "net", op: "span" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
