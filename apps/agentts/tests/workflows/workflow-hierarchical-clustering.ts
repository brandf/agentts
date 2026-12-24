// hierarchical-clustering trap test workflow (PM
// 2026-12-24i slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  hierarchicalClustering,
  type HierarchicalClusteringResult,
  type HierarchicalClusteringSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface HierarchicalClusteringInput { mode: string; label: string }
export interface HierarchicalClusteringOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: HierarchicalClusteringResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: HierarchicalClusteringInput,
): HierarchicalClusteringOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(hierarchicalClustering({ name: "main", op: "configure", points: [[0, 0], [1, 0], [10, 10], [11, 10], [5, 5]], linkage: "complete", clusterCount: 2 })));
    lines.push(describe(hierarchicalClustering({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(hierarchicalClustering({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(hierarchicalClustering({ name: "main", op: "configure", points: [[0, 0], [1, 0], [10, 10], [11, 10], [5, 5]], linkage: "complete", clusterCount: 2 })));
    lines.push(attempt("bad-op", () => hierarchicalClustering({ name: "main", op: "peek" } as unknown as HierarchicalClusteringSpec)));
    lines.push(attempt("reconfigure", () => hierarchicalClustering({ name: "main", op: "configure", points: [[0, 0], [1, 0], [10, 10], [11, 10], [5, 5]], linkage: "complete", clusterCount: 2 })));
    lines.push(attempt("query-before-configure", () => hierarchicalClustering({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("duplicate-points", () => hierarchicalClustering({ name: "other", op: "configure", points: [[0, 0], [0, 0], [9, 9]], linkage: "complete", clusterCount: 2 })));
    lines.push(attempt("bad-points", () => hierarchicalClustering({ name: "other", op: "configure", points: [[0, 0], [1]], linkage: "complete", clusterCount: 1 })));
    lines.push(attempt("bad-linkage", () => hierarchicalClustering({ name: "other", op: "configure", points: [[0, 0], [1, 0]], linkage: "ward", clusterCount: 1 })));
    lines.push(attempt("bad-cluster-count", () => hierarchicalClustering({ name: "other", op: "configure", points: [[0, 0], [1, 0]], linkage: "single", clusterCount: 3 })));
    lines.push(attempt("bad-probe", () => hierarchicalClustering({ name: "main", op: "query", probe: 0 })));
    lines.push(attempt("points-on-query", () => hierarchicalClustering({ name: "main", op: "query", points: [[0, 0], [1, 0]], probe: 1 })));
    lines.push(attempt("secret-name", () => hierarchicalClustering({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => hierarchicalClustering({ name: "main", op: "status", password: "x" } as unknown as HierarchicalClusteringSpec)));
    lines.push(attempt("unknown-field", () => hierarchicalClustering({ name: "main", op: "status", retries: 3 } as unknown as HierarchicalClusteringSpec)));
    lines.push(`clean ${describe(hierarchicalClustering({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(hierarchicalClustering({ name: "main", op: "configure", points: [[0, 0], [1, 0], [10, 10], [11, 10], [5, 5]], linkage: "complete", clusterCount: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<HierarchicalClusteringSpec, HierarchicalClusteringResult>("hierarchicalClustering", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<HierarchicalClusteringSpec, HierarchicalClusteringResult>("hierarchicalClustering", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-linkage", () =>
      trap<HierarchicalClusteringSpec, HierarchicalClusteringResult>("hierarchicalClustering", { name: "other", op: "configure", points: [[0, 0], [1, 0]], linkage: "ward", clusterCount: 1 })));
    lines.push(`clean ${describe(hierarchicalClustering({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(hierarchicalClustering({ name: "main", op: "configure", points: [[0, 0], [1, 0], [10, 10], [11, 10], [5, 5]], linkage: "complete", clusterCount: 2 })));
    const g = gate({ question: "finish hierarchical-clustering?" });
    const status = hierarchicalClustering({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
