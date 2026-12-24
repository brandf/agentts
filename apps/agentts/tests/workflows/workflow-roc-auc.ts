// roc-auc trap test workflow (PM
// 2026-12-23w slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  rocAuc,
  type RocAucResult,
  type RocAucSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RocAucInput { mode: string; label: string }
export interface RocAucOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RocAucResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:examples=${r.examples.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RocAucInput,
): RocAucOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p1", label: 1, score: 0.9 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p2", label: 1, score: 0.7 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "n1", label: 0, score: 0.6 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "n2", label: 0, score: 0.8 })));
    lines.push(describe(rocAuc({ name: "main", op: "compute" })));
    lines.push(describe(rocAuc({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p1", label: 1, score: 0.9 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p2", label: 1, score: 0.7 })));
    lines.push(attempt("bad-op", () => rocAuc({ name: "main", op: "peek" } as unknown as RocAucSpec)));
    lines.push(attempt("single-class", () => rocAuc({ name: "main", op: "compute" })));
    lines.push(attempt("duplicate-id", () => rocAuc({ name: "main", op: "add-example", id: "p1", label: 0, score: 0.1 })));
    lines.push(attempt("compute-over-empty", () => rocAuc({ name: "fresh", op: "compute" })));
    lines.push(attempt("bad-label", () => rocAuc({ name: "main", op: "add-example", id: "x1", label: 2, score: 0.5 })));
    lines.push(attempt("bad-score", () => rocAuc({ name: "main", op: "add-example", id: "x2", label: 1, score: 2 })));
    lines.push(attempt("score-on-compute", () => rocAuc({ name: "main", op: "compute", score: 0.5 })));
    lines.push(attempt("secret-name", () => rocAuc({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => rocAuc({ name: "main", op: "status", password: "x" } as unknown as RocAucSpec)));
    lines.push(attempt("unknown-field", () => rocAuc({ name: "main", op: "status", retries: 3 } as unknown as RocAucSpec)));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "n1", label: 0, score: 0.6 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "n2", label: 0, score: 0.8 })));
    lines.push(`clean ${describe(rocAuc({ name: "main", op: "compute" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p1", label: 1, score: 0.9 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RocAucSpec, RocAucResult>("rocAuc", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RocAucSpec, RocAucResult>("rocAuc", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-score", () =>
      trap<RocAucSpec, RocAucResult>("rocAuc", { name: "other", op: "add-example", id: "x9", label: 1, score: "high" })));
    lines.push(`clean ${describe(rocAuc({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p1", label: 1, score: 0.9 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "p2", label: 1, score: 0.7 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "n1", label: 0, score: 0.6 })));
    lines.push(describe(rocAuc({ name: "main", op: "add-example", id: "n2", label: 0, score: 0.8 })));
    const g = gate({ question: "finish roc-auc?" });
    const status = rocAuc({ name: "main", op: "compute" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
