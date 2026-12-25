// morisita-horn-similarity trap test workflow (sequence 2026-12-25u slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  morisitaHornSimilarity,
  type MorisitaHornSimilarityResult,
  type MorisitaHornSimilaritySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MorisitaHornSimilarityInput { mode: string; label: string }
export interface MorisitaHornSimilarityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MorisitaHornSimilarityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MorisitaHornSimilarityInput,
): MorisitaHornSimilarityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(morisitaHornSimilarity({ name: "main", op: "configure", groupA: [50, 30, 20, 0], groupB: [10, 20, 30, 40] })));
    lines.push(describe(morisitaHornSimilarity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(morisitaHornSimilarity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(morisitaHornSimilarity({ name: "main", op: "configure", groupA: [50, 30, 20, 0], groupB: [10, 20, 30, 40] })));
    lines.push(attempt("bad-op", () => morisitaHornSimilarity({ name: "main", op: "peek" } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(attempt("reconfigure", () => morisitaHornSimilarity({ name: "main", op: "configure", groupA: [50, 30, 20, 0], groupB: [10, 20, 30, 40] })));
    lines.push(attempt("query-before-configure", () => morisitaHornSimilarity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-groupA", () => morisitaHornSimilarity({ name: "other", op: "configure", groupA: [], groupB: [10, 20, 30, 40] } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(attempt("bad-groupB", () => morisitaHornSimilarity({ name: "other", op: "configure", groupA: [50, 30, 20, 0], groupB: [] } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(attempt("bad-probe", () => morisitaHornSimilarity({ name: "main", op: "query", probe: 0 } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(attempt("groupA-on-query", () => morisitaHornSimilarity({ name: "main", op: "query", groupA: [50, 30, 20, 0], probe: 1 } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(attempt("secret-name", () => morisitaHornSimilarity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => morisitaHornSimilarity({ name: "main", op: "status", password: "x" } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(attempt("unknown-field", () => morisitaHornSimilarity({ name: "main", op: "status", retries: 3 } as unknown as MorisitaHornSimilaritySpec)));
    lines.push(`clean ${describe(morisitaHornSimilarity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(morisitaHornSimilarity({ name: "main", op: "configure", groupA: [50, 30, 20, 0], groupB: [10, 20, 30, 40] })));
    lines.push(attempt("direct-garbage", () =>
      trap<MorisitaHornSimilaritySpec, MorisitaHornSimilarityResult>("morisitaHornSimilarity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MorisitaHornSimilaritySpec, MorisitaHornSimilarityResult>("morisitaHornSimilarity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-groupB", () =>
      trap<MorisitaHornSimilaritySpec, MorisitaHornSimilarityResult>("morisitaHornSimilarity", { name: "other", op: "configure", groupA: [50, 30, 20, 0], groupB: [] })));
    lines.push(`clean ${describe(morisitaHornSimilarity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(morisitaHornSimilarity({ name: "main", op: "configure", groupA: [50, 30, 20, 0], groupB: [10, 20, 30, 40] })));
    const g = gate({ question: "finish morisita-horn-similarity?" });
    const status = morisitaHornSimilarity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
