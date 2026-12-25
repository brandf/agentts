// partial-auc trap test workflow (PM 2026-12-25j slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  partialAuc,
  type PartialAucResult,
  type PartialAucSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PartialAucInput { mode: string; label: string }
export interface PartialAucOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PartialAucResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PartialAucInput,
): PartialAucOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(partialAuc({ name: "main", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0.5 })));
    lines.push(describe(partialAuc({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(partialAuc({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(partialAuc({ name: "main", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0.5 })));
    lines.push(attempt("bad-op", () => partialAuc({ name: "main", op: "peek" } as unknown as PartialAucSpec)));
    lines.push(attempt("reconfigure", () => partialAuc({ name: "main", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0.5 })));
    lines.push(attempt("query-before-configure", () => partialAuc({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-scores", () => partialAuc({ name: "other", op: "configure", scores: [0.95], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0.5 } as unknown as PartialAucSpec)));
    lines.push(attempt("bad-outcomes", () => partialAuc({ name: "other", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1], maxfpr: 0.5 } as unknown as PartialAucSpec)));
    lines.push(attempt("bad-maxfpr", () => partialAuc({ name: "other", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0 } as unknown as PartialAucSpec)));
    lines.push(attempt("bad-probe", () => partialAuc({ name: "main", op: "query", probe: 0 } as unknown as PartialAucSpec)));
    lines.push(attempt("scores-on-query", () => partialAuc({ name: "main", op: "query", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], probe: 1 } as unknown as PartialAucSpec)));
    lines.push(attempt("secret-name", () => partialAuc({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => partialAuc({ name: "main", op: "status", password: "x" } as unknown as PartialAucSpec)));
    lines.push(attempt("unknown-field", () => partialAuc({ name: "main", op: "status", retries: 3 } as unknown as PartialAucSpec)));
    lines.push(`clean ${describe(partialAuc({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(partialAuc({ name: "main", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0.5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<PartialAucSpec, PartialAucResult>("partialAuc", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PartialAucSpec, PartialAucResult>("partialAuc", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-maxfpr", () =>
      trap<PartialAucSpec, PartialAucResult>("partialAuc", { name: "other", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0 })));
    lines.push(`clean ${describe(partialAuc({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(partialAuc({ name: "main", op: "configure", scores: [0.95, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3], outcomes: [1, 1, 0, 1, 0, 0, 1, 0], maxfpr: 0.5 })));
    const g = gate({ question: "finish partial-auc?" });
    const status = partialAuc({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
