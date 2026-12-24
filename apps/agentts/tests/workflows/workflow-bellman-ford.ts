// bellman-ford trap test workflow (PM
// 2026-12-23r slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bellmanFord,
  type BellmanFordResult,
  type BellmanFordSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BellmanFordInput { mode: string; label: string }
export interface BellmanFordOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BellmanFordResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:routes=${r.routes.join(";") || "-"}`;
}

export default function run(
  input: BellmanFordInput,
): BellmanFordOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "c", weight: 5 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "b", to: "c", weight: -4 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "c", to: "d", weight: 3 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "b", to: "d", weight: 6 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "route", from: "a", to: "d" })));
    lines.push(describe(bellmanFord({ name: "route1", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "b", weight: 1 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "b", to: "c", weight: -2 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "c", to: "b", weight: 1 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "x", to: "y", weight: 1 })));
    lines.push(attempt("bad-op", () => bellmanFord({ name: "route1", op: "peek" } as unknown as BellmanFordSpec)));
    lines.push(attempt("self-edge", () => bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "a", weight: 1 })));
    lines.push(attempt("duplicate-edge", () => bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "b", weight: 9 })));
    lines.push(attempt("negative-cycle", () => bellmanFord({ name: "route1", op: "route", from: "a", to: "c" })));
    lines.push(attempt("unknown-endpoint", () => bellmanFord({ name: "route1", op: "route", from: "a", to: "zz" })));
    lines.push(attempt("unreachable", () => bellmanFord({ name: "route1", op: "route", from: "a", to: "y" })));
    lines.push(attempt("weight-on-route", () => bellmanFord({ name: "route1", op: "route", from: "a", to: "b", weight: 1 })));
    lines.push(attempt("bad-weight", () => bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "z", weight: 1.5 })));
    lines.push(attempt("secret-name", () => bellmanFord({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bellmanFord({ name: "route1", op: "status", password: "x" } as unknown as BellmanFordSpec)));
    lines.push(attempt("unknown-field", () => bellmanFord({ name: "route1", op: "status", retries: 3 } as unknown as BellmanFordSpec)));
    lines.push(`clean ${describe(bellmanFord({ name: "route1", op: "route", from: "x", to: "y" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "b", weight: -1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BellmanFordSpec, BellmanFordResult>("bellmanFord", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BellmanFordSpec, BellmanFordResult>("bellmanFord", { name: "route1", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-weight-garbage", () =>
      trap<BellmanFordSpec, BellmanFordResult>("bellmanFord", { name: "route1", op: "add-edge", from: "b", to: "c", weight: "heavy" })));
    lines.push(`clean ${describe(bellmanFord({ name: "route1", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "a", to: "b", weight: 2 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "b", to: "c", weight: -4 })));
    lines.push(describe(bellmanFord({ name: "route1", op: "add-edge", from: "c", to: "d", weight: 3 })));
    const g = gate({ question: "finish bellman-ford?" });
    const status = bellmanFord({ name: "route1", op: "route", from: "a", to: "d" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
