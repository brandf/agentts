// avl-tree trap test workflow (PM
// 2026-12-23z slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  avlTree,
  type AvlTreeResult,
  type AvlTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AvlTreeInput { mode: string; label: string }
export interface AvlTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AvlTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AvlTreeInput,
): AvlTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(avlTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 25] })));
    lines.push(describe(avlTree({ name: "main", op: "search", key: 25 })));
    lines.push(describe(avlTree({ name: "main", op: "search", key: 99 })));
    lines.push(describe(avlTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(avlTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 25] })));
    lines.push(attempt("bad-op", () => avlTree({ name: "main", op: "peek" } as unknown as AvlTreeSpec)));
    lines.push(attempt("reconfigure", () => avlTree({ name: "main", op: "configure", keys: [1] })));
    lines.push(attempt("search-before-configure", () => avlTree({ name: "fresh", op: "search", key: 1 })));
    lines.push(attempt("duplicate-key", () => avlTree({ name: "other", op: "configure", keys: [5, 5] })));
    lines.push(attempt("bad-key", () => avlTree({ name: "main", op: "search", key: 1.5 })));
    lines.push(attempt("keys-on-search", () => avlTree({ name: "main", op: "search", key: 25, keys: [1] })));
    lines.push(attempt("secret-name", () => avlTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => avlTree({ name: "main", op: "status", password: "x" } as unknown as AvlTreeSpec)));
    lines.push(attempt("unknown-field", () => avlTree({ name: "main", op: "status", retries: 3 } as unknown as AvlTreeSpec)));
    lines.push(`clean ${describe(avlTree({ name: "main", op: "search", key: 25 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(avlTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 25] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AvlTreeSpec, AvlTreeResult>("avlTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AvlTreeSpec, AvlTreeResult>("avlTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-key", () =>
      trap<AvlTreeSpec, AvlTreeResult>("avlTree", { name: "other", op: "configure", keys: [5, 5] })));
    lines.push(`clean ${describe(avlTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(avlTree({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 25] })));
    const g = gate({ question: "finish avl-tree?" });
    const status = avlTree({ name: "main", op: "search", key: 25 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
