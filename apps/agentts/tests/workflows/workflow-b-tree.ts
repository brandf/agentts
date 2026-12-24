// b-tree trap test workflow (PM
// 2026-12-24b slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bTree,
  type BTreeResult,
  type BTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BTreeInput { mode: string; label: string }
export interface BTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BTreeInput,
): BTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bTree({ name: "main", op: "configure", degree: 2, keys: [10, 20, 5, 6, 12, 30, 7, 17] })));
    lines.push(describe(bTree({ name: "main", op: "query", probe: 12, lo: 5, hi: 17 })));
    lines.push(describe(bTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bTree({ name: "main", op: "configure", degree: 2, keys: [10, 20, 5, 6, 12, 30, 7, 17] })));
    lines.push(attempt("bad-op", () => bTree({ name: "main", op: "peek" } as unknown as BTreeSpec)));
    lines.push(attempt("reconfigure", () => bTree({ name: "main", op: "configure", degree: 2, keys: [1] })));
    lines.push(attempt("query-before-configure", () => bTree({ name: "fresh", op: "query", probe: 1, lo: 0, hi: 9 })));
    lines.push(attempt("duplicate-key", () => bTree({ name: "other", op: "configure", degree: 2, keys: [1, 1] })));
    lines.push(attempt("bad-degree", () => bTree({ name: "other", op: "configure", degree: 1, keys: [1] })));
    lines.push(attempt("empty-keys", () => bTree({ name: "other", op: "configure", degree: 2, keys: [] })));
    lines.push(attempt("missing-key", () => bTree({ name: "main", op: "query", probe: 99, lo: 0, hi: 100 })));
    lines.push(attempt("bad-range", () => bTree({ name: "main", op: "query", probe: 12, lo: 17, hi: 5 })));
    lines.push(attempt("degree-on-query", () => bTree({ name: "main", op: "query", probe: 12, lo: 5, hi: 17, degree: 2 })));
    lines.push(attempt("secret-name", () => bTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bTree({ name: "main", op: "status", password: "x" } as unknown as BTreeSpec)));
    lines.push(attempt("unknown-field", () => bTree({ name: "main", op: "status", retries: 3 } as unknown as BTreeSpec)));
    lines.push(`clean ${describe(bTree({ name: "main", op: "query", probe: 12, lo: 5, hi: 17 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bTree({ name: "main", op: "configure", degree: 2, keys: [10, 20, 5, 6, 12, 30, 7, 17] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BTreeSpec, BTreeResult>("bTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BTreeSpec, BTreeResult>("bTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-key", () =>
      trap<BTreeSpec, BTreeResult>("bTree", { name: "other", op: "configure", degree: 2, keys: [1, 1] })));
    lines.push(`clean ${describe(bTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bTree({ name: "main", op: "configure", degree: 2, keys: [10, 20, 5, 6, 12, 30, 7, 17] })));
    const g = gate({ question: "finish b-tree?" });
    const status = bTree({ name: "main", op: "query", probe: 12, lo: 5, hi: 17 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
