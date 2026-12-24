// fenwick-tree trap test workflow (PM
// 2026-12-23q slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  fenwickTree,
  type FenwickTreeResult,
  type FenwickTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface FenwickTreeInput { mode: string; label: string }
export interface FenwickTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: FenwickTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:cells=${r.cells.join(";") || "-"}:history=${r.history.join(";") || "-"}`;
}

export default function run(
  input: FenwickTreeInput,
): FenwickTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(fenwickTree({ name: "counter", op: "configure", size: 5 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "add", index: 1, delta: 3 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "add", index: 3, delta: 4 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "add", index: 1, delta: 2 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "prefix", index: 3 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "prefix", index: 1 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(fenwickTree({ name: "counter", op: "configure", size: 5 })));
    lines.push(attempt("bad-op", () => fenwickTree({ name: "counter", op: "peek" } as unknown as FenwickTreeSpec)));
    lines.push(attempt("reconfigure", () => fenwickTree({ name: "counter", op: "configure", size: 3 })));
    lines.push(attempt("add-before-configure", () => fenwickTree({ name: "fresh", op: "add", index: 1, delta: 1 })));
    lines.push(attempt("index-out-of-range", () => fenwickTree({ name: "counter", op: "add", index: 6, delta: 1 })));
    lines.push(attempt("zero-delta", () => fenwickTree({ name: "counter", op: "add", index: 1, delta: 0 })));
    lines.push(attempt("size-on-add", () => fenwickTree({ name: "counter", op: "add", index: 1, delta: 1, size: 5 })));
    lines.push(attempt("secret-name", () => fenwickTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => fenwickTree({ name: "counter", op: "status", password: "x" } as unknown as FenwickTreeSpec)));
    lines.push(attempt("unknown-field", () => fenwickTree({ name: "counter", op: "status", retries: 3 } as unknown as FenwickTreeSpec)));
    lines.push(`clean ${describe(fenwickTree({ name: "counter", op: "add", index: 1, delta: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(fenwickTree({ name: "counter", op: "configure", size: 5 })));
    lines.push(attempt("direct-garbage", () =>
      trap<FenwickTreeSpec, FenwickTreeResult>("fenwickTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<FenwickTreeSpec, FenwickTreeResult>("fenwickTree", { name: "counter", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-delta-garbage", () =>
      trap<FenwickTreeSpec, FenwickTreeResult>("fenwickTree", { name: "counter", op: "add", index: 1, delta: "x" })));
    lines.push(`clean ${describe(fenwickTree({ name: "counter", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(fenwickTree({ name: "counter", op: "configure", size: 5 })));
    lines.push(describe(fenwickTree({ name: "counter", op: "add", index: 1, delta: 3 })));
    const g = gate({ question: "finish fenwick-tree?" });
    const status = fenwickTree({ name: "counter", op: "prefix", index: 1 });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
