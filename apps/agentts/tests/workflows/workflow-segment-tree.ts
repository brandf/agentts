// segment-tree trap test workflow (PM
// 2026-12-23r slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  segmentTree,
  type SegmentTreeResult,
  type SegmentTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SegmentTreeInput { mode: string; label: string }
export interface SegmentTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SegmentTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:cells=${r.cells.join(";") || "-"}:queries=${r.queries.join(";") || "-"}`;
}

export default function run(
  input: SegmentTreeInput,
): SegmentTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(segmentTree({ name: "win", op: "configure", size: 5 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 1, value: 4 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 2, value: -2 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 3, value: 7 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 5, value: 3 })));
    lines.push(describe(segmentTree({ name: "win", op: "range", lo: 2, hi: 4 })));
    lines.push(describe(segmentTree({ name: "win", op: "range", lo: 1, hi: 5 })));
    lines.push(describe(segmentTree({ name: "win", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(segmentTree({ name: "win", op: "configure", size: 3 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 2, value: 9 })));
    lines.push(attempt("bad-op", () => segmentTree({ name: "win", op: "peek" } as unknown as SegmentTreeSpec)));
    lines.push(attempt("reconfigure", () => segmentTree({ name: "win", op: "configure", size: 3 })));
    lines.push(attempt("update-before-configure", () => segmentTree({ name: "fresh", op: "update", index: 1, value: 1 })));
    lines.push(attempt("range-before-configure", () => segmentTree({ name: "fresh", op: "range", lo: 1, hi: 1 })));
    lines.push(attempt("index-out-of-bounds", () => segmentTree({ name: "win", op: "update", index: 4, value: 1 })));
    lines.push(attempt("range-out-of-bounds", () => segmentTree({ name: "win", op: "range", lo: 1, hi: 4 })));
    lines.push(attempt("range-inverted", () => segmentTree({ name: "win", op: "range", lo: 3, hi: 2 })));
    lines.push(attempt("size-on-update", () => segmentTree({ name: "win", op: "update", index: 1, value: 1, size: 3 })));
    lines.push(attempt("bad-value", () => segmentTree({ name: "win", op: "update", index: 1, value: 1.5 })));
    lines.push(attempt("secret-name", () => segmentTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => segmentTree({ name: "win", op: "status", password: "x" } as unknown as SegmentTreeSpec)));
    lines.push(attempt("unknown-field", () => segmentTree({ name: "win", op: "status", retries: 3 } as unknown as SegmentTreeSpec)));
    lines.push(`clean ${describe(segmentTree({ name: "win", op: "range", lo: 1, hi: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(segmentTree({ name: "win", op: "configure", size: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SegmentTreeSpec, SegmentTreeResult>("segmentTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SegmentTreeSpec, SegmentTreeResult>("segmentTree", { name: "win", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-index-garbage", () =>
      trap<SegmentTreeSpec, SegmentTreeResult>("segmentTree", { name: "win", op: "update", index: "two", value: 1 })));
    lines.push(`clean ${describe(segmentTree({ name: "win", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(segmentTree({ name: "win", op: "configure", size: 3 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 1, value: 5 })));
    lines.push(describe(segmentTree({ name: "win", op: "update", index: 3, value: -1 })));
    const g = gate({ question: "finish segment-tree?" });
    const status = segmentTree({ name: "win", op: "range", lo: 1, hi: 3 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
