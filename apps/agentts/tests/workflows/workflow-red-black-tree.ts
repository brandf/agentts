// red-black-tree trap test workflow (PM
// 2026-12-24b slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  redBlackTree,
  type RedBlackTreeResult,
  type RedBlackTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RedBlackTreeInput { mode: string; label: string }
export interface RedBlackTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RedBlackTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RedBlackTreeInput,
): RedBlackTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(redBlackTree({ name: "main", op: "configure", keys: [41, 38, 31, 12, 19, 8] })));
    lines.push(describe(redBlackTree({ name: "main", op: "query", probe: 19, lo: 12, hi: 38 })));
    lines.push(describe(redBlackTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(redBlackTree({ name: "main", op: "configure", keys: [41, 38, 31, 12, 19, 8] })));
    lines.push(attempt("bad-op", () => redBlackTree({ name: "main", op: "peek" } as unknown as RedBlackTreeSpec)));
    lines.push(attempt("reconfigure", () => redBlackTree({ name: "main", op: "configure", keys: [1] })));
    lines.push(attempt("query-before-configure", () => redBlackTree({ name: "fresh", op: "query", probe: 1, lo: 0, hi: 9 })));
    lines.push(attempt("duplicate-key", () => redBlackTree({ name: "other", op: "configure", keys: [1, 1] })));
    lines.push(attempt("empty-keys", () => redBlackTree({ name: "other", op: "configure", keys: [] })));
    lines.push(attempt("missing-key", () => redBlackTree({ name: "main", op: "query", probe: 99, lo: 0, hi: 100 })));
    lines.push(attempt("bad-range", () => redBlackTree({ name: "main", op: "query", probe: 19, lo: 38, hi: 12 })));
    lines.push(attempt("keys-on-query", () => redBlackTree({ name: "main", op: "query", probe: 19, lo: 12, hi: 38, keys: [1] })));
    lines.push(attempt("secret-name", () => redBlackTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => redBlackTree({ name: "main", op: "status", password: "x" } as unknown as RedBlackTreeSpec)));
    lines.push(attempt("unknown-field", () => redBlackTree({ name: "main", op: "status", retries: 3 } as unknown as RedBlackTreeSpec)));
    lines.push(`clean ${describe(redBlackTree({ name: "main", op: "query", probe: 19, lo: 12, hi: 38 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(redBlackTree({ name: "main", op: "configure", keys: [41, 38, 31, 12, 19, 8] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RedBlackTreeSpec, RedBlackTreeResult>("redBlackTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RedBlackTreeSpec, RedBlackTreeResult>("redBlackTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-key", () =>
      trap<RedBlackTreeSpec, RedBlackTreeResult>("redBlackTree", { name: "other", op: "configure", keys: [1, 1] })));
    lines.push(`clean ${describe(redBlackTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(redBlackTree({ name: "main", op: "configure", keys: [41, 38, 31, 12, 19, 8] })));
    const g = gate({ question: "finish red-black-tree?" });
    const status = redBlackTree({ name: "main", op: "query", probe: 19, lo: 12, hi: 38 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
