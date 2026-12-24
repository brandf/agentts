// binary-heap trap test workflow (PM
// 2026-12-23y slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  binaryHeap,
  type BinaryHeapResult,
  type BinaryHeapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BinaryHeapInput { mode: string; label: string }
export interface BinaryHeapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BinaryHeapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BinaryHeapInput,
): BinaryHeapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(binaryHeap({ name: "main", op: "configure", values: [7, 3, 9, 3, 1, 8] })));
    lines.push(describe(binaryHeap({ name: "main", op: "extract" })));
    lines.push(describe(binaryHeap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(binaryHeap({ name: "main", op: "configure", values: [7, 3, 9, 3, 1, 8] })));
    lines.push(attempt("bad-op", () => binaryHeap({ name: "main", op: "peek" } as unknown as BinaryHeapSpec)));
    lines.push(attempt("reconfigure", () => binaryHeap({ name: "main", op: "configure", values: [1] })));
    lines.push(attempt("extract-before-configure", () => binaryHeap({ name: "fresh", op: "extract" })));
    lines.push(attempt("bad-values", () => binaryHeap({ name: "other", op: "configure", values: [1.5] })));
    lines.push(describe(binaryHeap({ name: "solo", op: "configure", values: [5] })));
    lines.push(describe(binaryHeap({ name: "solo", op: "extract" })));
    lines.push(attempt("empty-heap", () => binaryHeap({ name: "solo", op: "extract" })));
    lines.push(attempt("values-on-extract", () => binaryHeap({ name: "main", op: "extract", values: [1] })));
    lines.push(attempt("secret-name", () => binaryHeap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => binaryHeap({ name: "main", op: "status", password: "x" } as unknown as BinaryHeapSpec)));
    lines.push(attempt("unknown-field", () => binaryHeap({ name: "main", op: "status", retries: 3 } as unknown as BinaryHeapSpec)));
    lines.push(`clean ${describe(binaryHeap({ name: "main", op: "extract" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(binaryHeap({ name: "main", op: "configure", values: [7, 3, 9, 3, 1, 8] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BinaryHeapSpec, BinaryHeapResult>("binaryHeap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BinaryHeapSpec, BinaryHeapResult>("binaryHeap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-values", () =>
      trap<BinaryHeapSpec, BinaryHeapResult>("binaryHeap", { name: "other", op: "configure", values: ["x"] })));
    lines.push(`clean ${describe(binaryHeap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(binaryHeap({ name: "main", op: "configure", values: [7, 3, 9, 3, 1, 8] })));
    const g = gate({ question: "finish binary-heap?" });
    const status = binaryHeap({ name: "main", op: "extract" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
