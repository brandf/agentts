// spectral-clustering trap test workflow (PM
// 2026-12-24o slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  spectralClustering,
  type SpectralClusteringResult,
  type SpectralClusteringSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SpectralClusteringInput { mode: string; label: string }
export interface SpectralClusteringOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SpectralClusteringResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SpectralClusteringInput,
): SpectralClusteringOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(spectralClustering({ name: "main", op: "configure", adjacency: [[0, 5, 5, 0, 0, 0], [5, 0, 5, 0, 0, 0], [5, 5, 0, 1, 0, 0], [0, 0, 1, 0, 5, 5], [0, 0, 0, 5, 0, 5], [0, 0, 0, 5, 5, 0]] })));
    lines.push(describe(spectralClustering({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(spectralClustering({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(spectralClustering({ name: "main", op: "configure", adjacency: [[0, 5, 5, 0, 0, 0], [5, 0, 5, 0, 0, 0], [5, 5, 0, 1, 0, 0], [0, 0, 1, 0, 5, 5], [0, 0, 0, 5, 0, 5], [0, 0, 0, 5, 5, 0]] })));
    lines.push(attempt("bad-op", () => spectralClustering({ name: "main", op: "peek" } as unknown as SpectralClusteringSpec)));
    lines.push(attempt("reconfigure", () => spectralClustering({ name: "main", op: "configure", adjacency: [[0, 5, 5, 0, 0, 0], [5, 0, 5, 0, 0, 0], [5, 5, 0, 1, 0, 0], [0, 0, 1, 0, 5, 5], [0, 0, 0, 5, 0, 5], [0, 0, 0, 5, 5, 0]] })));
    lines.push(attempt("query-before-configure", () => spectralClustering({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adjacency", () => spectralClustering({ name: "other", op: "configure", adjacency: [[0, 1], [2, 0]] } as unknown as SpectralClusteringSpec)));
    lines.push(attempt("bad-adjacency-isolated", () => spectralClustering({ name: "other", op: "configure", adjacency: [[0, 1, 0], [1, 0, 0], [0, 0, 0]] } as unknown as SpectralClusteringSpec)));
    lines.push(attempt("bad-probe", () => spectralClustering({ name: "main", op: "query", probe: 0 } as unknown as SpectralClusteringSpec)));
    lines.push(attempt("adjacency-on-query", () => spectralClustering({ name: "main", op: "query", adjacency: [[0, 1], [1, 0]], probe: 1 } as unknown as SpectralClusteringSpec)));
    lines.push(attempt("secret-name", () => spectralClustering({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => spectralClustering({ name: "main", op: "status", password: "x" } as unknown as SpectralClusteringSpec)));
    lines.push(attempt("unknown-field", () => spectralClustering({ name: "main", op: "status", retries: 3 } as unknown as SpectralClusteringSpec)));
    lines.push(`clean ${describe(spectralClustering({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(spectralClustering({ name: "main", op: "configure", adjacency: [[0, 5, 5, 0, 0, 0], [5, 0, 5, 0, 0, 0], [5, 5, 0, 1, 0, 0], [0, 0, 1, 0, 5, 5], [0, 0, 0, 5, 0, 5], [0, 0, 0, 5, 5, 0]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SpectralClusteringSpec, SpectralClusteringResult>("spectralClustering", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SpectralClusteringSpec, SpectralClusteringResult>("spectralClustering", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-adjacency", () =>
      trap<SpectralClusteringSpec, SpectralClusteringResult>("spectralClustering", { name: "other", op: "configure", adjacency: [[0, -1], [-1, 0]] })));
    lines.push(`clean ${describe(spectralClustering({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(spectralClustering({ name: "main", op: "configure", adjacency: [[0, 5, 5, 0, 0, 0], [5, 0, 5, 0, 0, 0], [5, 5, 0, 1, 0, 0], [0, 0, 1, 0, 5, 5], [0, 0, 0, 5, 0, 5], [0, 0, 0, 5, 5, 0]] })));
    const g = gate({ question: "finish spectral-clustering?" });
    const status = spectralClustering({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
