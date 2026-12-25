// quadratic-discriminant-analysis trap test workflow (PM 2026-12-24t slice 3).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  quadraticDiscriminantAnalysis,
  type QuadraticDiscriminantAnalysisResult,
  type QuadraticDiscriminantAnalysisSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface QuadraticDiscriminantAnalysisInput { mode: string; label: string }
export interface QuadraticDiscriminantAnalysisOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: QuadraticDiscriminantAnalysisResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: QuadraticDiscriminantAnalysisInput,
): QuadraticDiscriminantAnalysisOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(quadraticDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 })));
    lines.push(describe(quadraticDiscriminantAnalysis({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(quadraticDiscriminantAnalysis({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(quadraticDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 })));
    lines.push(attempt("bad-op", () => quadraticDiscriminantAnalysis({ name: "main", op: "peek" } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("reconfigure", () => quadraticDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 })));
    lines.push(attempt("query-before-configure", () => quadraticDiscriminantAnalysis({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => quadraticDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [1]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-labels", () => quadraticDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 9], target: [1, 2], regularization: 0.1 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-target", () => quadraticDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1], regularization: 0.1 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-regularization", () => quadraticDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: -1 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-probe", () => quadraticDiscriminantAnalysis({ name: "main", op: "query", probe: 0 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("points-on-query", () => quadraticDiscriminantAnalysis({ name: "main", op: "query", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], probe: 1 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("secret-name", () => quadraticDiscriminantAnalysis({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => quadraticDiscriminantAnalysis({ name: "main", op: "status", password: "x" } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(attempt("unknown-field", () => quadraticDiscriminantAnalysis({ name: "main", op: "status", retries: 3 } as unknown as QuadraticDiscriminantAnalysisSpec)));
    lines.push(`clean ${describe(quadraticDiscriminantAnalysis({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(quadraticDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 })));
    lines.push(attempt("direct-garbage", () =>
      trap<QuadraticDiscriminantAnalysisSpec, QuadraticDiscriminantAnalysisResult>("quadraticDiscriminantAnalysis", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<QuadraticDiscriminantAnalysisSpec, QuadraticDiscriminantAnalysisResult>("quadraticDiscriminantAnalysis", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-regularization", () =>
      trap<QuadraticDiscriminantAnalysisSpec, QuadraticDiscriminantAnalysisResult>("quadraticDiscriminantAnalysis", { name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: -1 })));
    lines.push(`clean ${describe(quadraticDiscriminantAnalysis({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(quadraticDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [0.5, 0.5], [4, 4], [4, 5], [5, 4], [5, 5], [4.5, 4.5]], labels: [0, 0, 0, 0, 0, 1, 1, 1, 1, 1], target: [1, 2], regularization: 0.1 })));
    const g = gate({ question: "finish quadratic-discriminant-analysis?" });
    const status = quadraticDiscriminantAnalysis({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
