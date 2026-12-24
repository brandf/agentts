// cosine-similarity trap test workflow (PM
// 2026-12-24i slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cosineSimilarity,
  type CosineSimilarityResult,
  type CosineSimilaritySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CosineSimilarityInput { mode: string; label: string }
export interface CosineSimilarityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CosineSimilarityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CosineSimilarityInput,
): CosineSimilarityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cosineSimilarity({ name: "main", op: "configure", vectors: [[1, 0], [1, 1], [0, 2], [2, 1]], queryVec: [1, 1] })));
    lines.push(describe(cosineSimilarity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(cosineSimilarity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cosineSimilarity({ name: "main", op: "configure", vectors: [[1, 0], [1, 1], [0, 2], [2, 1]], queryVec: [1, 1] })));
    lines.push(attempt("bad-op", () => cosineSimilarity({ name: "main", op: "peek" } as unknown as CosineSimilaritySpec)));
    lines.push(attempt("reconfigure", () => cosineSimilarity({ name: "main", op: "configure", vectors: [[1, 0], [1, 1], [0, 2], [2, 1]], queryVec: [1, 1] })));
    lines.push(attempt("query-before-configure", () => cosineSimilarity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("dimension-mismatch", () => cosineSimilarity({ name: "other", op: "configure", vectors: [[1, 0], [1]], queryVec: [1, 1] })));
    lines.push(attempt("zero-vector", () => cosineSimilarity({ name: "other", op: "configure", vectors: [[1, 0], [0, 0]], queryVec: [1, 1] })));
    lines.push(attempt("bad-vectors", () => cosineSimilarity({ name: "other", op: "configure", vectors: [[1, 0]], queryVec: [1, 1] })));
    lines.push(attempt("bad-query-vec", () => cosineSimilarity({ name: "other", op: "configure", vectors: [[1, 0], [0, 1]], queryVec: [0, 0] })));
    lines.push(attempt("bad-probe", () => cosineSimilarity({ name: "main", op: "query", probe: 0 })));
    lines.push(attempt("vectors-on-query", () => cosineSimilarity({ name: "main", op: "query", vectors: [[1, 0], [0, 1]], probe: 1 })));
    lines.push(attempt("secret-name", () => cosineSimilarity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cosineSimilarity({ name: "main", op: "status", password: "x" } as unknown as CosineSimilaritySpec)));
    lines.push(attempt("unknown-field", () => cosineSimilarity({ name: "main", op: "status", retries: 3 } as unknown as CosineSimilaritySpec)));
    lines.push(`clean ${describe(cosineSimilarity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cosineSimilarity({ name: "main", op: "configure", vectors: [[1, 0], [1, 1], [0, 2], [2, 1]], queryVec: [1, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CosineSimilaritySpec, CosineSimilarityResult>("cosineSimilarity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CosineSimilaritySpec, CosineSimilarityResult>("cosineSimilarity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-zero-vector", () =>
      trap<CosineSimilaritySpec, CosineSimilarityResult>("cosineSimilarity", { name: "other", op: "configure", vectors: [[1, 0], [0, 0]], queryVec: [1, 1] })));
    lines.push(`clean ${describe(cosineSimilarity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cosineSimilarity({ name: "main", op: "configure", vectors: [[1, 0], [1, 1], [0, 2], [2, 1]], queryVec: [1, 1] })));
    const g = gate({ question: "finish cosine-similarity?" });
    const status = cosineSimilarity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
