// binomial-heap trap test workflow (PM
// 2026-12-24d slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  binomialHeap,
  type BinomialHeapResult,
  type BinomialHeapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BinomialHeapInput { mode: string; label: string }
export interface BinomialHeapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BinomialHeapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BinomialHeapInput,
): BinomialHeapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(binomialHeap({ name: "main", op: "configure", entries: ["a:5", "b:2", "c:8", "d:1", "e:9", "f:3", "g:7", "h:4"] })));
    lines.push(describe(binomialHeap({ name: "main", op: "query", takes: 3 })));
    lines.push(describe(binomialHeap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(binomialHeap({ name: "main", op: "configure", entries: ["a:5", "b:2", "c:8", "d:1", "e:9", "f:3", "g:7", "h:4"] })));
    lines.push(attempt("bad-op", () => binomialHeap({ name: "main", op: "peek" } as unknown as BinomialHeapSpec)));
    lines.push(attempt("reconfigure", () => binomialHeap({ name: "main", op: "configure", entries: ["a:1", "b:2"] })));
    lines.push(attempt("query-before-configure", () => binomialHeap({ name: "fresh", op: "query", takes: 1 })));
    lines.push(attempt("bad-entry", () => binomialHeap({ name: "other", op: "configure", entries: ["a", "b:2"] })));
    lines.push(attempt("duplicate-entry", () => binomialHeap({ name: "other", op: "configure", entries: ["a:1", "a:2"] })));
    lines.push(attempt("bad-takes", () => binomialHeap({ name: "main", op: "query", takes: 0 })));
    lines.push(attempt("takes-too-many", () => binomialHeap({ name: "main", op: "query", takes: 9 })));
    lines.push(attempt("entries-on-query", () => binomialHeap({ name: "main", op: "query", entries: ["a:1", "b:2"], takes: 1 })));
    lines.push(attempt("secret-name", () => binomialHeap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => binomialHeap({ name: "main", op: "status", password: "x" } as unknown as BinomialHeapSpec)));
    lines.push(attempt("unknown-field", () => binomialHeap({ name: "main", op: "status", retries: 3 } as unknown as BinomialHeapSpec)));
    lines.push(`clean ${describe(binomialHeap({ name: "main", op: "query", takes: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(binomialHeap({ name: "main", op: "configure", entries: ["a:5", "b:2", "c:8", "d:1", "e:9", "f:3", "g:7", "h:4"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BinomialHeapSpec, BinomialHeapResult>("binomialHeap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BinomialHeapSpec, BinomialHeapResult>("binomialHeap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-takes-too-many", () =>
      trap<BinomialHeapSpec, BinomialHeapResult>("binomialHeap", { name: "main", op: "query", takes: 9 })));
    lines.push(`clean ${describe(binomialHeap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(binomialHeap({ name: "main", op: "configure", entries: ["a:5", "b:2", "c:8", "d:1", "e:9", "f:3", "g:7", "h:4"] })));
    const g = gate({ question: "finish binomial-heap?" });
    const status = binomialHeap({ name: "main", op: "query", takes: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
