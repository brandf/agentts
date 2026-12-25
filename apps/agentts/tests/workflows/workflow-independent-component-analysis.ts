// independent-component-analysis trap test workflow (PM
// 2026-12-24r slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  independentComponentAnalysis,
  type IndependentComponentAnalysisResult,
  type IndependentComponentAnalysisSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IndependentComponentAnalysisInput { mode: string; label: string }
export interface IndependentComponentAnalysisOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IndependentComponentAnalysisResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IndependentComponentAnalysisInput,
): IndependentComponentAnalysisOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(independentComponentAnalysis({ name: "main", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 100 })));
    lines.push(describe(independentComponentAnalysis({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(independentComponentAnalysis({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(independentComponentAnalysis({ name: "main", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 100 })));
    lines.push(attempt("bad-op", () => independentComponentAnalysis({ name: "main", op: "peek" } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("reconfigure", () => independentComponentAnalysis({ name: "main", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 100 })));
    lines.push(attempt("query-before-configure", () => independentComponentAnalysis({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => independentComponentAnalysis({ name: "other", op: "configure", matrix: [[2, 1], [1]], components: 2, iterations: 100 } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("bad-components", () => independentComponentAnalysis({ name: "other", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 9, iterations: 100 } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("bad-iterations", () => independentComponentAnalysis({ name: "other", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 0 } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("bad-probe", () => independentComponentAnalysis({ name: "main", op: "query", probe: 0 } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("matrix-on-query", () => independentComponentAnalysis({ name: "main", op: "query", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], probe: 1 } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("secret-name", () => independentComponentAnalysis({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => independentComponentAnalysis({ name: "main", op: "status", password: "x" } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(attempt("unknown-field", () => independentComponentAnalysis({ name: "main", op: "status", retries: 3 } as unknown as IndependentComponentAnalysisSpec)));
    lines.push(`clean ${describe(independentComponentAnalysis({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(independentComponentAnalysis({ name: "main", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 100 })));
    lines.push(attempt("direct-garbage", () =>
      trap<IndependentComponentAnalysisSpec, IndependentComponentAnalysisResult>("independentComponentAnalysis", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IndependentComponentAnalysisSpec, IndependentComponentAnalysisResult>("independentComponentAnalysis", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<IndependentComponentAnalysisSpec, IndependentComponentAnalysisResult>("independentComponentAnalysis", { name: "other", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 0 })));
    lines.push(`clean ${describe(independentComponentAnalysis({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(independentComponentAnalysis({ name: "main", op: "configure", matrix: [[2, 1, 0], [1, 3, 1], [0, 1, 2], [3, 0, 1], [1, 2, 3], [4, 1, 1], [0, 3, 2], [2, 2, 0]], components: 2, iterations: 100 })));
    const g = gate({ question: "finish independent-component-analysis?" });
    const status = independentComponentAnalysis({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
