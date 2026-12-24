// treap trap test workflow (PM
// 2026-12-23y slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  treap,
  type TreapResult,
  type TreapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TreapInput { mode: string; label: string }
export interface TreapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TreapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TreapInput,
): TreapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(treap({ name: "main", op: "configure", keys: [50, 30, 70, 20, 40, 60, 80] })));
    lines.push(describe(treap({ name: "main", op: "search", key: 40 })));
    lines.push(describe(treap({ name: "main", op: "search", key: 45 })));
    lines.push(describe(treap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(treap({ name: "main", op: "configure", keys: [50, 30, 70, 20, 40, 60, 80] })));
    lines.push(attempt("bad-op", () => treap({ name: "main", op: "peek" } as unknown as TreapSpec)));
    lines.push(attempt("reconfigure", () => treap({ name: "main", op: "configure", keys: [1] })));
    lines.push(attempt("search-before-configure", () => treap({ name: "fresh", op: "search", key: 50 })));
    lines.push(attempt("duplicate-key", () => treap({ name: "other", op: "configure", keys: [50, 50] })));
    lines.push(attempt("bad-keys", () => treap({ name: "other", op: "configure", keys: [] })));
    lines.push(attempt("bad-key", () => treap({ name: "main", op: "search", key: 1.5 })));
    lines.push(attempt("keys-on-search", () => treap({ name: "main", op: "search", key: 50, keys: [50] })));
    lines.push(attempt("secret-name", () => treap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => treap({ name: "main", op: "status", password: "x" } as unknown as TreapSpec)));
    lines.push(attempt("unknown-field", () => treap({ name: "main", op: "status", retries: 3 } as unknown as TreapSpec)));
    lines.push(`clean ${describe(treap({ name: "main", op: "search", key: 80 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(treap({ name: "main", op: "configure", keys: [50, 30, 70, 20, 40, 60, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TreapSpec, TreapResult>("treap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TreapSpec, TreapResult>("treap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-key", () =>
      trap<TreapSpec, TreapResult>("treap", { name: "other", op: "configure", keys: [50, 50] })));
    lines.push(`clean ${describe(treap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(treap({ name: "main", op: "configure", keys: [50, 30, 70, 20, 40, 60, 80] })));
    const g = gate({ question: "finish treap?" });
    const status = treap({ name: "main", op: "search", key: 40 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
