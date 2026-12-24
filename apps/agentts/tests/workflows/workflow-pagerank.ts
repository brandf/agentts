// pagerank trap test workflow (PM
// 2026-12-23o slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  pageRank,
  type PageRankResult,
  type PageRankSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PageRankInput { mode: string; label: string }
export interface PageRankOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PageRankResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(",") || "-"}`;
}

export default function run(
  input: PageRankInput,
): PageRankOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "alpha", to: "beta" })));
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "beta", to: "gamma" })));
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "gamma", to: "alpha" })));
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "gamma", to: "beta" })));
    lines.push(describe(pageRank({ name: "shared", op: "rank" })));
    lines.push(describe(pageRank({ name: "shared", op: "rank", dampingMilli: 0 })));
    lines.push(describe(pageRank({ name: "shared", op: "status", node: "alpha" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "alpha", to: "beta" })));
    lines.push(attempt("bad-op", () => pageRank({ name: "shared", op: "peek" } as unknown as PageRankSpec)));
    lines.push(attempt("self-edge", () => pageRank({ name: "shared", op: "addEdge", from: "alpha", to: "alpha" })));
    lines.push(attempt("duplicate-edge", () => pageRank({ name: "shared", op: "addEdge", from: "alpha", to: "beta" })));
    lines.push(attempt("unknown-node", () => pageRank({ name: "shared", op: "status", node: "ghost" })));
    lines.push(attempt("damping-over", () => pageRank({ name: "shared", op: "rank", dampingMilli: 1000 })));
    lines.push(attempt("node-on-add", () => pageRank({ name: "shared", op: "addEdge", from: "beta", to: "gamma", node: "alpha" })));
    lines.push(attempt("secret-name", () => pageRank({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => pageRank({ name: "shared", op: "status", password: "x" } as unknown as PageRankSpec)));
    lines.push(attempt("unknown-field", () => pageRank({ name: "shared", op: "status", retries: 3 } as unknown as PageRankSpec)));
    lines.push(`clean ${describe(pageRank({ name: "shared", op: "addEdge", from: "beta", to: "gamma" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "alpha", to: "beta" })));
    lines.push(attempt("direct-garbage", () =>
      trap<PageRankSpec, PageRankResult>("pageRank", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PageRankSpec, PageRankResult>("pageRank", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-from-garbage", () =>
      trap<PageRankSpec, PageRankResult>("pageRank", { name: "shared", op: "addEdge", from: 7, to: "beta" })));
    lines.push(`clean ${describe(pageRank({ name: "shared", op: "rank" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "alpha", to: "beta" })));
    const g = gate({ question: "finish pagerank?" });
    lines.push(describe(pageRank({ name: "shared", op: "addEdge", from: "beta", to: "alpha" })));
    const status = pageRank({ name: "shared", op: "rank" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
