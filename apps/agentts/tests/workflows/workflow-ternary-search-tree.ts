// ternary-search-tree trap test workflow (PM
// 2026-12-24e slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ternarySearchTree,
  type TernarySearchTreeResult,
  type TernarySearchTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TernarySearchTreeInput { mode: string; label: string }
export interface TernarySearchTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TernarySearchTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TernarySearchTreeInput,
): TernarySearchTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ternarySearchTree({ name: "main", op: "configure", words: ["cat", "car", "card", "dog", "do"] })));
    lines.push(describe(ternarySearchTree({ name: "main", op: "query", word: "card" })));
    lines.push(describe(ternarySearchTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ternarySearchTree({ name: "main", op: "configure", words: ["cat", "car", "card", "dog", "do"] })));
    lines.push(attempt("bad-op", () => ternarySearchTree({ name: "main", op: "peek" } as unknown as TernarySearchTreeSpec)));
    lines.push(attempt("reconfigure", () => ternarySearchTree({ name: "main", op: "configure", words: ["cat", "car", "card", "dog", "do"] })));
    lines.push(attempt("query-before-configure", () => ternarySearchTree({ name: "fresh", op: "query", word: "card" })));
    lines.push(attempt("bad-words", () => ternarySearchTree({ name: "other", op: "configure", words: ["cat", "cat"] })));
    lines.push(attempt("bad-word", () => ternarySearchTree({ name: "main", op: "query", word: "Card!" })));
    lines.push(attempt("words-on-query", () => ternarySearchTree({ name: "main", op: "query", words: ["cat", "car"], word: "card" })));
    lines.push(attempt("secret-name", () => ternarySearchTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ternarySearchTree({ name: "main", op: "status", password: "x" } as unknown as TernarySearchTreeSpec)));
    lines.push(attempt("unknown-field", () => ternarySearchTree({ name: "main", op: "status", retries: 3 } as unknown as TernarySearchTreeSpec)));
    lines.push(`clean ${describe(ternarySearchTree({ name: "main", op: "query", word: "card" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ternarySearchTree({ name: "main", op: "configure", words: ["cat", "car", "card", "dog", "do"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TernarySearchTreeSpec, TernarySearchTreeResult>("ternarySearchTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TernarySearchTreeSpec, TernarySearchTreeResult>("ternarySearchTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-word", () =>
      trap<TernarySearchTreeSpec, TernarySearchTreeResult>("ternarySearchTree", { name: "main", op: "query", word: "" })));
    lines.push(`clean ${describe(ternarySearchTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ternarySearchTree({ name: "main", op: "configure", words: ["cat", "car", "card", "dog", "do"] })));
    const g = gate({ question: "finish ternary-search-tree?" });
    const status = ternarySearchTree({ name: "main", op: "query", word: "card" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
