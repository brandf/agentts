// trie trap test workflow (PM
// 2026-12-23o slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  trie,
  type TrieResult,
  type TrieSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TrieInput { mode: string; label: string }
export interface TrieOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TrieResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:terms=${r.terms.join(",") || "-"}`;
}

export default function run(
  input: TrieInput,
): TrieOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(trie({ name: "shared", op: "insert", term: "deploy" })));
    lines.push(describe(trie({ name: "shared", op: "insert", term: "debug" })));
    lines.push(describe(trie({ name: "shared", op: "insert", term: "delete" })));
    lines.push(describe(trie({ name: "shared", op: "insert", term: "build" })));
    lines.push(describe(trie({ name: "shared", op: "insert", term: "bundle" })));
    lines.push(describe(trie({ name: "shared", op: "complete", prefix: "de", limit: 2 })));
    lines.push(describe(trie({ name: "shared", op: "complete", prefix: "bu" })));
    lines.push(describe(trie({ name: "shared", op: "complete", prefix: "zz" })));
    lines.push(describe(trie({ name: "shared", op: "status", term: "deploy" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(trie({ name: "shared", op: "insert", term: "deploy" })));
    lines.push(attempt("bad-op", () => trie({ name: "shared", op: "peek" } as unknown as TrieSpec)));
    lines.push(attempt("duplicate-term", () => trie({ name: "shared", op: "insert", term: "deploy" })));
    lines.push(attempt("empty-term", () => trie({ name: "shared", op: "insert", term: "" })));
    lines.push(attempt("empty-prefix", () => trie({ name: "shared", op: "complete", prefix: "" })));
    lines.push(attempt("zero-limit", () => trie({ name: "shared", op: "complete", prefix: "de", limit: 0 })));
    lines.push(attempt("over-limit", () => trie({ name: "shared", op: "complete", prefix: "de", limit: 51 })));
    lines.push(attempt("unknown-term", () => trie({ name: "shared", op: "status", term: "ghost" })));
    lines.push(attempt("prefix-on-insert", () => trie({ name: "shared", op: "insert", term: "debug", prefix: "de" })));
    lines.push(attempt("secret-name", () => trie({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => trie({ name: "shared", op: "status", password: "x" } as unknown as TrieSpec)));
    lines.push(attempt("unknown-field", () => trie({ name: "shared", op: "status", retries: 3 } as unknown as TrieSpec)));
    lines.push(`clean ${describe(trie({ name: "shared", op: "complete", prefix: "de" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(trie({ name: "shared", op: "insert", term: "deploy" })));
    lines.push(attempt("direct-garbage", () =>
      trap<TrieSpec, TrieResult>("trie", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TrieSpec, TrieResult>("trie", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-term-garbage", () =>
      trap<TrieSpec, TrieResult>("trie", { name: "shared", op: "insert", term: 7 })));
    lines.push(`clean ${describe(trie({ name: "shared", op: "complete", prefix: "dep" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(trie({ name: "shared", op: "insert", term: "deploy" })));
    const g = gate({ question: "finish trie?" });
    lines.push(describe(trie({ name: "shared", op: "insert", term: "debug" })));
    const status = trie({ name: "shared", op: "complete", prefix: "de" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
