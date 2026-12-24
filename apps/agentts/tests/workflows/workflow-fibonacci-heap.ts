// fibonacci-heap trap test workflow (PM
// 2026-12-24c slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fibonacciHeap,
  type FibonacciHeapResult,
  type FibonacciHeapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FibonacciHeapInput { mode: string; label: string }
export interface FibonacciHeapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FibonacciHeapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: FibonacciHeapInput,
): FibonacciHeapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fibonacciHeap({ name: "main", op: "configure", entries: ["a:10", "b:3", "c:7", "d:1", "e:8", "f:4", "g:9", "h:2"] })));
    lines.push(describe(fibonacciHeap({ name: "main", op: "extract", decreases: ["a:0"], takes: 3 })));
    lines.push(describe(fibonacciHeap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fibonacciHeap({ name: "main", op: "configure", entries: ["a:10", "b:3", "c:7", "d:1", "e:8", "f:4", "g:9", "h:2"] })));
    lines.push(attempt("bad-op", () => fibonacciHeap({ name: "main", op: "peek" } as unknown as FibonacciHeapSpec)));
    lines.push(attempt("reconfigure", () => fibonacciHeap({ name: "main", op: "configure", entries: ["x:1"] })));
    lines.push(attempt("extract-before-configure", () => fibonacciHeap({ name: "fresh", op: "extract", takes: 1 })));
    lines.push(attempt("duplicate-entry", () => fibonacciHeap({ name: "other", op: "configure", entries: ["a:1", "a:2"] })));
    lines.push(attempt("bad-entry", () => fibonacciHeap({ name: "other", op: "configure", entries: ["a"] })));
    lines.push(attempt("bad-decrease", () => fibonacciHeap({ name: "main", op: "extract", decreases: ["a:99"], takes: 1 })));
    lines.push(attempt("missing-decrease", () => fibonacciHeap({ name: "main", op: "extract", decreases: ["z:0"], takes: 1 })));
    lines.push(attempt("extract-too-many", () => fibonacciHeap({ name: "main", op: "extract", takes: 9 })));
    lines.push(attempt("zero-takes", () => fibonacciHeap({ name: "main", op: "extract", takes: 0 })));
    lines.push(attempt("entries-on-extract", () => fibonacciHeap({ name: "main", op: "extract", takes: 1, entries: ["a:1"] })));
    lines.push(attempt("secret-name", () => fibonacciHeap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fibonacciHeap({ name: "main", op: "status", password: "x" } as unknown as FibonacciHeapSpec)));
    lines.push(attempt("unknown-field", () => fibonacciHeap({ name: "main", op: "status", retries: 3 } as unknown as FibonacciHeapSpec)));
    lines.push(`clean ${describe(fibonacciHeap({ name: "main", op: "extract", decreases: ["a:0"], takes: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fibonacciHeap({ name: "main", op: "configure", entries: ["a:10", "b:3", "c:7", "d:1", "e:8", "f:4", "g:9", "h:2"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<FibonacciHeapSpec, FibonacciHeapResult>("fibonacciHeap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FibonacciHeapSpec, FibonacciHeapResult>("fibonacciHeap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate", () =>
      trap<FibonacciHeapSpec, FibonacciHeapResult>("fibonacciHeap", { name: "other", op: "configure", entries: ["a:1", "a:2"] })));
    lines.push(`clean ${describe(fibonacciHeap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fibonacciHeap({ name: "main", op: "configure", entries: ["a:10", "b:3", "c:7", "d:1", "e:8", "f:4", "g:9", "h:2"] })));
    const g = gate({ question: "finish fibonacci-heap?" });
    const status = fibonacciHeap({ name: "main", op: "extract", decreases: ["a:0"], takes: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
