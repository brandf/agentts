// b-plus-tree trap test workflow (PM
// 2026-12-24e slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bPlusTree,
  type BPlusTreeResult,
  type BPlusTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BPlusTreeInput { mode: string; label: string }
export interface BPlusTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BPlusTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: BPlusTreeInput,
): BPlusTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bPlusTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(describe(bPlusTree({ name: "main", op: "query", probe: 50 })));
    lines.push(describe(bPlusTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bPlusTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(attempt("bad-op", () => bPlusTree({ name: "main", op: "peek" } as unknown as BPlusTreeSpec)));
    lines.push(attempt("reconfigure", () => bPlusTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(attempt("query-before-configure", () => bPlusTree({ name: "fresh", op: "query", probe: 50 })));
    lines.push(attempt("bad-keys", () => bPlusTree({ name: "other", op: "configure", keys: [10, 10] })));
    lines.push(attempt("bad-probe", () => bPlusTree({ name: "main", op: "query", probe: -1 })));
    lines.push(attempt("keys-on-query", () => bPlusTree({ name: "main", op: "query", keys: [10, 20], probe: 50 })));
    lines.push(attempt("secret-name", () => bPlusTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bPlusTree({ name: "main", op: "status", password: "x" } as unknown as BPlusTreeSpec)));
    lines.push(attempt("unknown-field", () => bPlusTree({ name: "main", op: "status", retries: 3 } as unknown as BPlusTreeSpec)));
    lines.push(`clean ${describe(bPlusTree({ name: "main", op: "query", probe: 50 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bPlusTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<BPlusTreeSpec, BPlusTreeResult>("bPlusTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BPlusTreeSpec, BPlusTreeResult>("bPlusTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-probe", () =>
      trap<BPlusTreeSpec, BPlusTreeResult>("bPlusTree", { name: "main", op: "query", probe: -5 })));
    lines.push(`clean ${describe(bPlusTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bPlusTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    const g = gate({ question: "finish b-plus-tree?" });
    const status = bPlusTree({ name: "main", op: "query", probe: 50 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
