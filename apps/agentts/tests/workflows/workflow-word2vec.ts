// word2vec trap test workflow (PM
// 2026-12-24s slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  word2vec,
  type Word2vecResult,
  type Word2vecSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface Word2vecInput { mode: string; label: string }
export interface Word2vecOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: Word2vecResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: Word2vecInput,
): Word2vecOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(word2vec({ name: "main", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 })));
    lines.push(describe(word2vec({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(word2vec({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(word2vec({ name: "main", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 })));
    lines.push(attempt("bad-op", () => word2vec({ name: "main", op: "peek" } as unknown as Word2vecSpec)));
    lines.push(attempt("reconfigure", () => word2vec({ name: "main", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 })));
    lines.push(attempt("query-before-configure", () => word2vec({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-corpus", () => word2vec({ name: "other", op: "configure", corpus: ["King", "queen", "man", "woman", "king", "royal", "queen", "royal"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 } as unknown as Word2vecSpec)));
    lines.push(attempt("bad-window", () => word2vec({ name: "other", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 0, dimensions: 4, negatives: 3, iterations: 100, seed: 11 } as unknown as Word2vecSpec)));
    lines.push(attempt("bad-dimensions", () => word2vec({ name: "other", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 1, negatives: 3, iterations: 100, seed: 11 } as unknown as Word2vecSpec)));
    lines.push(attempt("bad-negatives", () => word2vec({ name: "other", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 0, iterations: 100, seed: 11 } as unknown as Word2vecSpec)));
    lines.push(attempt("bad-iterations", () => word2vec({ name: "other", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 0, seed: 11 } as unknown as Word2vecSpec)));
    lines.push(attempt("bad-seed", () => word2vec({ name: "other", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: -1 } as unknown as Word2vecSpec)));
    lines.push(attempt("bad-probe", () => word2vec({ name: "main", op: "query", probe: 0 } as unknown as Word2vecSpec)));
    lines.push(attempt("corpus-on-query", () => word2vec({ name: "main", op: "query", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], probe: 1 } as unknown as Word2vecSpec)));
    lines.push(attempt("secret-name", () => word2vec({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => word2vec({ name: "main", op: "status", password: "x" } as unknown as Word2vecSpec)));
    lines.push(attempt("unknown-field", () => word2vec({ name: "main", op: "status", retries: 3 } as unknown as Word2vecSpec)));
    lines.push(`clean ${describe(word2vec({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(word2vec({ name: "main", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 })));
    lines.push(attempt("direct-garbage", () =>
      trap<Word2vecSpec, Word2vecResult>("word2vec", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<Word2vecSpec, Word2vecResult>("word2vec", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<Word2vecSpec, Word2vecResult>("word2vec", { name: "other", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: -1 })));
    lines.push(`clean ${describe(word2vec({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(word2vec({ name: "main", op: "configure", corpus: ["king", "queen", "man", "woman", "king", "royal", "queen", "royal", "man", "king", "woman", "queen", "royal", "crown", "king", "crown", "queen", "crown", "man", "woman", "royal", "crown", "king", "queen"], window: 2, dimensions: 4, negatives: 3, iterations: 100, seed: 11 })));
    const g = gate({ question: "finish word2vec?" });
    const status = word2vec({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
