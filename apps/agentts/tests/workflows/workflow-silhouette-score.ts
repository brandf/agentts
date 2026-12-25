// silhouette-score trap test workflow (PM 2026-12-25k slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  silhouetteScore,
  type SilhouetteScoreResult,
  type SilhouetteScoreSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SilhouetteScoreInput { mode: string; label: string }
export interface SilhouetteScoreOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SilhouetteScoreResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SilhouetteScoreInput,
): SilhouetteScoreOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(silhouetteScore({ name: "main", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(describe(silhouetteScore({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(silhouetteScore({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(silhouetteScore({ name: "main", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => silhouetteScore({ name: "main", op: "peek" } as unknown as SilhouetteScoreSpec)));
    lines.push(attempt("reconfigure", () => silhouetteScore({ name: "main", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => silhouetteScore({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => silhouetteScore({ name: "other", op: "configure", points: [[0]], labels: [1, 1, 2, 2, 3, 3] } as unknown as SilhouetteScoreSpec)));
    lines.push(attempt("bad-labels", () => silhouetteScore({ name: "other", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1] } as unknown as SilhouetteScoreSpec)));
    lines.push(attempt("bad-probe", () => silhouetteScore({ name: "main", op: "query", probe: 0 } as unknown as SilhouetteScoreSpec)));
    lines.push(attempt("points-on-query", () => silhouetteScore({ name: "main", op: "query", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], probe: 1 } as unknown as SilhouetteScoreSpec)));
    lines.push(attempt("secret-name", () => silhouetteScore({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => silhouetteScore({ name: "main", op: "status", password: "x" } as unknown as SilhouetteScoreSpec)));
    lines.push(attempt("unknown-field", () => silhouetteScore({ name: "main", op: "status", retries: 3 } as unknown as SilhouetteScoreSpec)));
    lines.push(`clean ${describe(silhouetteScore({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(silhouetteScore({ name: "main", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SilhouetteScoreSpec, SilhouetteScoreResult>("silhouetteScore", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SilhouetteScoreSpec, SilhouetteScoreResult>("silhouetteScore", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-labels", () =>
      trap<SilhouetteScoreSpec, SilhouetteScoreResult>("silhouetteScore", { name: "other", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1] })));
    lines.push(`clean ${describe(silhouetteScore({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(silhouetteScore({ name: "main", op: "configure", points: [[0, 0], [0, 1], [10, 10], [10, 11], [20, 0], [20, 1]], labels: [1, 1, 2, 2, 3, 3] })));
    const g = gate({ question: "finish silhouette-score?" });
    const status = silhouetteScore({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
