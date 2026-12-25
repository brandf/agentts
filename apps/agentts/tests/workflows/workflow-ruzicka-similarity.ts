// ruzicka-similarity trap test workflow (sequence 2026-12-25t slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ruzickaSimilarity,
  type RuzickaSimilarityResult,
  type RuzickaSimilaritySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RuzickaSimilarityInput { mode: string; label: string }
export interface RuzickaSimilarityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RuzickaSimilarityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RuzickaSimilarityInput,
): RuzickaSimilarityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ruzickaSimilarity({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 0, 10] })));
    lines.push(describe(ruzickaSimilarity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ruzickaSimilarity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ruzickaSimilarity({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 0, 10] })));
    lines.push(attempt("bad-op", () => ruzickaSimilarity({ name: "main", op: "peek" } as unknown as RuzickaSimilaritySpec)));
    lines.push(attempt("reconfigure", () => ruzickaSimilarity({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 0, 10] })));
    lines.push(attempt("query-before-configure", () => ruzickaSimilarity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => ruzickaSimilarity({ name: "other", op: "configure", groupA: [], groupB: [40, 30, 0, 10] } as unknown as RuzickaSimilaritySpec)));
    lines.push(attempt("bad-groupB", () => ruzickaSimilarity({ name: "other", op: "configure", groupA: [10, 20, 30, 0], groupB: [] } as unknown as RuzickaSimilaritySpec)));
    lines.push(attempt("bad-probe", () => ruzickaSimilarity({ name: "main", op: "query", probe: 0 } as unknown as RuzickaSimilaritySpec)));
    lines.push(attempt("groupA-on-query", () => ruzickaSimilarity({ name: "main", op: "query", groupA: [10, 20, 30, 0], probe: 1 } as unknown as RuzickaSimilaritySpec)));
    lines.push(attempt("secret-name", () => ruzickaSimilarity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ruzickaSimilarity({ name: "main", op: "status", password: "x" } as unknown as RuzickaSimilaritySpec)));
    lines.push(attempt("unknown-field", () => ruzickaSimilarity({ name: "main", op: "status", retries: 3 } as unknown as RuzickaSimilaritySpec)));
    lines.push(`clean ${describe(ruzickaSimilarity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ruzickaSimilarity({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 0, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RuzickaSimilaritySpec, RuzickaSimilarityResult>("ruzickaSimilarity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RuzickaSimilaritySpec, RuzickaSimilarityResult>("ruzickaSimilarity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<RuzickaSimilaritySpec, RuzickaSimilarityResult>("ruzickaSimilarity", { name: "other", op: "configure", groupA: [10, 20, 30, 0], groupB: [] })));
    lines.push(`clean ${describe(ruzickaSimilarity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ruzickaSimilarity({ name: "main", op: "configure", groupA: [10, 20, 30, 0], groupB: [40, 30, 0, 10] })));
    const g = gate({ question: "finish ruzicka-similarity?" });
    const status = ruzickaSimilarity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
