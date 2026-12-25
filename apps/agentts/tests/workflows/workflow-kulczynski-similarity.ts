// kulczynski-similarity trap test workflow (PM 2026-12-25m slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  kulczynskiSimilarity,
  type KulczynskiSimilarityResult,
  type KulczynskiSimilaritySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface KulczynskiSimilarityInput { mode: string; label: string }
export interface KulczynskiSimilarityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: KulczynskiSimilarityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: KulczynskiSimilarityInput,
): KulczynskiSimilarityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(kulczynskiSimilarity({ name: "main", op: "configure", firstset: [1, 2, 3], secondset: [2, 3, 4, 5] })));
    lines.push(describe(kulczynskiSimilarity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(kulczynskiSimilarity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(kulczynskiSimilarity({ name: "main", op: "configure", firstset: [1, 2, 3], secondset: [2, 3, 4, 5] })));
    lines.push(attempt("bad-op", () => kulczynskiSimilarity({ name: "main", op: "peek" } as unknown as KulczynskiSimilaritySpec)));
    lines.push(attempt("reconfigure", () => kulczynskiSimilarity({ name: "main", op: "configure", firstset: [1, 2, 3], secondset: [2, 3, 4, 5] })));
    lines.push(attempt("query-before-configure", () => kulczynskiSimilarity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstset", () => kulczynskiSimilarity({ name: "other", op: "configure", firstset: [], secondset: [2, 3, 4, 5] } as unknown as KulczynskiSimilaritySpec)));
    lines.push(attempt("bad-secondset", () => kulczynskiSimilarity({ name: "other", op: "configure", firstset: [1, 2, 3], secondset: [] } as unknown as KulczynskiSimilaritySpec)));
    lines.push(attempt("bad-probe", () => kulczynskiSimilarity({ name: "main", op: "query", probe: 0 } as unknown as KulczynskiSimilaritySpec)));
    lines.push(attempt("firstset-on-query", () => kulczynskiSimilarity({ name: "main", op: "query", firstset: [1, 2, 3], probe: 1 } as unknown as KulczynskiSimilaritySpec)));
    lines.push(attempt("secret-name", () => kulczynskiSimilarity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => kulczynskiSimilarity({ name: "main", op: "status", password: "x" } as unknown as KulczynskiSimilaritySpec)));
    lines.push(attempt("unknown-field", () => kulczynskiSimilarity({ name: "main", op: "status", retries: 3 } as unknown as KulczynskiSimilaritySpec)));
    lines.push(`clean ${describe(kulczynskiSimilarity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(kulczynskiSimilarity({ name: "main", op: "configure", firstset: [1, 2, 3], secondset: [2, 3, 4, 5] })));
    lines.push(attempt("direct-garbage", () =>
      trap<KulczynskiSimilaritySpec, KulczynskiSimilarityResult>("kulczynskiSimilarity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<KulczynskiSimilaritySpec, KulczynskiSimilarityResult>("kulczynskiSimilarity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondset", () =>
      trap<KulczynskiSimilaritySpec, KulczynskiSimilarityResult>("kulczynskiSimilarity", { name: "other", op: "configure", firstset: [1, 2, 3], secondset: [] })));
    lines.push(`clean ${describe(kulczynskiSimilarity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(kulczynskiSimilarity({ name: "main", op: "configure", firstset: [1, 2, 3], secondset: [2, 3, 4, 5] })));
    const g = gate({ question: "finish kulczynski-similarity?" });
    const status = kulczynskiSimilarity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
