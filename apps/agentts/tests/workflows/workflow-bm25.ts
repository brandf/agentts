// bm25 trap test workflow (PM
// 2026-12-24g slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bm25,
  type Bm25Result,
  type Bm25Spec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface Bm25Input { mode: string; label: string }
export interface Bm25Out { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: Bm25Result): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: Bm25Input,
): Bm25Out {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bm25({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable agent", "beta:agent journal state replay", "gamma:cnc spindle toolpath stock", "delta:agent memory context token budget memory"] })));
    lines.push(describe(bm25({ name: "main", op: "query", terms: ["agent", "memory"] })));
    lines.push(describe(bm25({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bm25({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable agent", "beta:agent journal state replay", "gamma:cnc spindle toolpath stock", "delta:agent memory context token budget memory"] })));
    lines.push(attempt("bad-op", () => bm25({ name: "main", op: "peek" } as unknown as Bm25Spec)));
    lines.push(attempt("reconfigure", () => bm25({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable agent", "beta:agent journal state replay", "gamma:cnc spindle toolpath stock", "delta:agent memory context token budget memory"] })));
    lines.push(attempt("query-before-configure", () => bm25({ name: "fresh", op: "query", terms: ["agent", "memory"] })));
    lines.push(attempt("bad-documents", () => bm25({ name: "other", op: "configure", documents: ["alpha:agent memory", "alpha:agent journal"] })));
    lines.push(attempt("bad-terms", () => bm25({ name: "main", op: "query", terms: ["agent", "agent"] })));
    lines.push(attempt("documents-on-query", () => bm25({ name: "main", op: "query", documents: ["alpha:agent memory", "beta:agent journal"], terms: ["agent"] })));
    lines.push(attempt("secret-name", () => bm25({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bm25({ name: "main", op: "status", password: "x" } as unknown as Bm25Spec)));
    lines.push(attempt("unknown-field", () => bm25({ name: "main", op: "status", retries: 3 } as unknown as Bm25Spec)));
    lines.push(`clean ${describe(bm25({ name: "main", op: "query", terms: ["agent", "memory"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bm25({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable agent", "beta:agent journal state replay", "gamma:cnc spindle toolpath stock", "delta:agent memory context token budget memory"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<Bm25Spec, Bm25Result>("bm25", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<Bm25Spec, Bm25Result>("bm25", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-terms", () =>
      trap<Bm25Spec, Bm25Result>("bm25", { name: "main", op: "query", terms: ["Agent"] })));
    lines.push(`clean ${describe(bm25({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bm25({ name: "main", op: "configure", documents: ["alpha:agent memory journal replay durable agent", "beta:agent journal state replay", "gamma:cnc spindle toolpath stock", "delta:agent memory context token budget memory"] })));
    const g = gate({ question: "finish bm25?" });
    const status = bm25({ name: "main", op: "query", terms: ["agent", "memory"] });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
