// label-propagation trap test workflow (PM 2026-12-24t slice 5).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  labelPropagation,
  type LabelPropagationResult,
  type LabelPropagationSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LabelPropagationInput { mode: string; label: string }
export interface LabelPropagationOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LabelPropagationResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LabelPropagationInput,
): LabelPropagationOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(labelPropagation({ name: "main", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 })));
    lines.push(describe(labelPropagation({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(labelPropagation({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(labelPropagation({ name: "main", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 })));
    lines.push(attempt("bad-op", () => labelPropagation({ name: "main", op: "peek" } as unknown as LabelPropagationSpec)));
    lines.push(attempt("reconfigure", () => labelPropagation({ name: "main", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 })));
    lines.push(attempt("query-before-configure", () => labelPropagation({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-adjacency", () => labelPropagation({ name: "other", op: "configure", adjacency: [[0, 2, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 } as unknown as LabelPropagationSpec)));
    lines.push(attempt("bad-labels", () => labelPropagation({ name: "other", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, 9], alpha: 0.8, iterations: 50 } as unknown as LabelPropagationSpec)));
    lines.push(attempt("bad-alpha", () => labelPropagation({ name: "other", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0, iterations: 50 } as unknown as LabelPropagationSpec)));
    lines.push(attempt("bad-iterations", () => labelPropagation({ name: "other", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 0 } as unknown as LabelPropagationSpec)));
    lines.push(attempt("bad-probe", () => labelPropagation({ name: "main", op: "query", probe: 0 } as unknown as LabelPropagationSpec)));
    lines.push(attempt("adjacency-on-query", () => labelPropagation({ name: "main", op: "query", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], probe: 1 } as unknown as LabelPropagationSpec)));
    lines.push(attempt("secret-name", () => labelPropagation({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => labelPropagation({ name: "main", op: "status", password: "x" } as unknown as LabelPropagationSpec)));
    lines.push(attempt("unknown-field", () => labelPropagation({ name: "main", op: "status", retries: 3 } as unknown as LabelPropagationSpec)));
    lines.push(`clean ${describe(labelPropagation({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(labelPropagation({ name: "main", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<LabelPropagationSpec, LabelPropagationResult>("labelPropagation", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LabelPropagationSpec, LabelPropagationResult>("labelPropagation", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<LabelPropagationSpec, LabelPropagationResult>("labelPropagation", { name: "other", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 0 })));
    lines.push(`clean ${describe(labelPropagation({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(labelPropagation({ name: "main", op: "configure", adjacency: [[0, 1, 1, 0, 0, 0], [1, 0, 1, 0, 0, 0], [1, 1, 0, 1, 0, 0], [0, 0, 1, 0, 1, 1], [0, 0, 0, 1, 0, 1], [0, 0, 0, 1, 1, 0]], labels: [0, -1, -1, 1, -1, -1], alpha: 0.8, iterations: 50 })));
    const g = gate({ question: "finish label-propagation?" });
    const status = labelPropagation({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
