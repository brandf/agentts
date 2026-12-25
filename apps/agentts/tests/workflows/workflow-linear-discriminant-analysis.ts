// linear-discriminant-analysis trap test workflow (PM
// 2026-12-24r slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  linearDiscriminantAnalysis,
  type LinearDiscriminantAnalysisResult,
  type LinearDiscriminantAnalysisSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LinearDiscriminantAnalysisInput { mode: string; label: string }
export interface LinearDiscriminantAnalysisOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LinearDiscriminantAnalysisResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LinearDiscriminantAnalysisInput,
): LinearDiscriminantAnalysisOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(linearDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 })));
    lines.push(describe(linearDiscriminantAnalysis({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(linearDiscriminantAnalysis({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(linearDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 })));
    lines.push(attempt("bad-op", () => linearDiscriminantAnalysis({ name: "main", op: "peek" } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("reconfigure", () => linearDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 })));
    lines.push(attempt("query-before-configure", () => linearDiscriminantAnalysis({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => linearDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [1]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-labels", () => linearDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0], dimensions: 2 } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-dimensions", () => linearDiscriminantAnalysis({ name: "other", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 9 } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("bad-probe", () => linearDiscriminantAnalysis({ name: "main", op: "query", probe: 0 } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("points-on-query", () => linearDiscriminantAnalysis({ name: "main", op: "query", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], probe: 1 } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("secret-name", () => linearDiscriminantAnalysis({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => linearDiscriminantAnalysis({ name: "main", op: "status", password: "x" } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(attempt("unknown-field", () => linearDiscriminantAnalysis({ name: "main", op: "status", retries: 3 } as unknown as LinearDiscriminantAnalysisSpec)));
    lines.push(`clean ${describe(linearDiscriminantAnalysis({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(linearDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LinearDiscriminantAnalysisSpec, LinearDiscriminantAnalysisResult>("linearDiscriminantAnalysis", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LinearDiscriminantAnalysisSpec, LinearDiscriminantAnalysisResult>("linearDiscriminantAnalysis", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dimensions", () =>
      trap<LinearDiscriminantAnalysisSpec, LinearDiscriminantAnalysisResult>("linearDiscriminantAnalysis", { name: "other", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 9 })));
    lines.push(`clean ${describe(linearDiscriminantAnalysis({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(linearDiscriminantAnalysis({ name: "main", op: "configure", points: [[0, 0], [0.6, 0.3], [-0.4, 0.5], [5, 0], [5.6, 0.3], [4.5, -0.4], [2.5, 5], [3.1, 5.4], [2, 4.6]], labels: [0, 0, 0, 1, 1, 1, 2, 2, 2], dimensions: 2 })));
    const g = gate({ question: "finish linear-discriminant-analysis?" });
    const status = linearDiscriminantAnalysis({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
