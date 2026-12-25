// birch-clustering trap test workflow (PM
// 2026-12-24p slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  birchClustering,
  type BirchClusteringResult,
  type BirchClusteringSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BirchClusteringInput { mode: string; label: string }
export interface BirchClusteringOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BirchClusteringResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BirchClusteringInput,
): BirchClusteringOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(birchClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], threshold: 0.5 })));
    lines.push(describe(birchClustering({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(birchClustering({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(birchClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], threshold: 0.5 })));
    lines.push(attempt("bad-op", () => birchClustering({ name: "main", op: "peek" } as unknown as BirchClusteringSpec)));
    lines.push(attempt("reconfigure", () => birchClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], threshold: 0.5 })));
    lines.push(attempt("query-before-configure", () => birchClustering({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => birchClustering({ name: "other", op: "configure", points: [[0, 0], [1]], threshold: 0.5 } as unknown as BirchClusteringSpec)));
    lines.push(attempt("bad-threshold", () => birchClustering({ name: "other", op: "configure", points: [[0, 0], [5, 5]], threshold: 0 } as unknown as BirchClusteringSpec)));
    lines.push(attempt("bad-probe", () => birchClustering({ name: "main", op: "query", probe: 0 } as unknown as BirchClusteringSpec)));
    lines.push(attempt("points-on-query", () => birchClustering({ name: "main", op: "query", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], probe: 1 } as unknown as BirchClusteringSpec)));
    lines.push(attempt("secret-name", () => birchClustering({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => birchClustering({ name: "main", op: "status", password: "x" } as unknown as BirchClusteringSpec)));
    lines.push(attempt("unknown-field", () => birchClustering({ name: "main", op: "status", retries: 3 } as unknown as BirchClusteringSpec)));
    lines.push(`clean ${describe(birchClustering({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(birchClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], threshold: 0.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BirchClusteringSpec, BirchClusteringResult>("birchClustering", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BirchClusteringSpec, BirchClusteringResult>("birchClustering", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-threshold", () =>
      trap<BirchClusteringSpec, BirchClusteringResult>("birchClustering", { name: "other", op: "configure", points: [[0, 0], [5, 5]], threshold: -1 })));
    lines.push(`clean ${describe(birchClustering({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(birchClustering({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], threshold: 0.5 })));
    const g = gate({ question: "finish birch-clustering?" });
    const status = birchClustering({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
