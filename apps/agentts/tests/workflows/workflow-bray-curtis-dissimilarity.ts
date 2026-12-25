// bray-curtis-dissimilarity trap test workflow (PM 2026-12-25n slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  brayCurtisDissimilarity,
  type BrayCurtisDissimilarityResult,
  type BrayCurtisDissimilaritySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BrayCurtisDissimilarityInput { mode: string; label: string }
export interface BrayCurtisDissimilarityOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BrayCurtisDissimilarityResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BrayCurtisDissimilarityInput,
): BrayCurtisDissimilarityOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(brayCurtisDissimilarity({ name: "main", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [4, 6, 5, 10] })));
    lines.push(describe(brayCurtisDissimilarity({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(brayCurtisDissimilarity({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(brayCurtisDissimilarity({ name: "main", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [4, 6, 5, 10] })));
    lines.push(attempt("bad-op", () => brayCurtisDissimilarity({ name: "main", op: "peek" } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(attempt("reconfigure", () => brayCurtisDissimilarity({ name: "main", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [4, 6, 5, 10] })));
    lines.push(attempt("query-before-configure", () => brayCurtisDissimilarity({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-firstabundances", () => brayCurtisDissimilarity({ name: "other", op: "configure", firstabundances: [], secondabundances: [4, 6, 5, 10] } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(attempt("bad-secondabundances", () => brayCurtisDissimilarity({ name: "other", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [] } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(attempt("bad-probe", () => brayCurtisDissimilarity({ name: "main", op: "query", probe: 0 } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(attempt("firstabundances-on-query", () => brayCurtisDissimilarity({ name: "main", op: "query", firstabundances: [10, 0, 5, 20], probe: 1 } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(attempt("secret-name", () => brayCurtisDissimilarity({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => brayCurtisDissimilarity({ name: "main", op: "status", password: "x" } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(attempt("unknown-field", () => brayCurtisDissimilarity({ name: "main", op: "status", retries: 3 } as unknown as BrayCurtisDissimilaritySpec)));
    lines.push(`clean ${describe(brayCurtisDissimilarity({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(brayCurtisDissimilarity({ name: "main", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [4, 6, 5, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BrayCurtisDissimilaritySpec, BrayCurtisDissimilarityResult>("brayCurtisDissimilarity", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BrayCurtisDissimilaritySpec, BrayCurtisDissimilarityResult>("brayCurtisDissimilarity", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-secondabundances", () =>
      trap<BrayCurtisDissimilaritySpec, BrayCurtisDissimilarityResult>("brayCurtisDissimilarity", { name: "other", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [] })));
    lines.push(`clean ${describe(brayCurtisDissimilarity({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(brayCurtisDissimilarity({ name: "main", op: "configure", firstabundances: [10, 0, 5, 20], secondabundances: [4, 6, 5, 10] })));
    const g = gate({ question: "finish bray-curtis-dissimilarity?" });
    const status = brayCurtisDissimilarity({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
