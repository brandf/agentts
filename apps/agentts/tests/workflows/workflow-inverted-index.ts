// Inverted-index trap test workflow (PM
// 2026-12-23m slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  invertedIndex,
  type InvertedIndexResult,
  type InvertedIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface InvertedIndexInput { mode: string; label: string }
export interface InvertedIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: InvertedIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: InvertedIndexInput,
): InvertedIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc1", terms: ["alpha", "beta"] })));
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc2", terms: ["beta", "gamma"] })));
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc3", terms: ["alpha", "beta", "gamma"] })));
    lines.push(describe(invertedIndex({ name: "index", op: "search", terms: ["alpha", "beta"] })));
    lines.push(describe(invertedIndex({ name: "index", op: "search", terms: ["delta"] })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc1", terms: ["alpha"] })));
    lines.push(attempt("bad-op", () => invertedIndex({ name: "index", op: "peek" } as unknown as InvertedIndexSpec)));
    lines.push(attempt("bad-doc", () => invertedIndex({ name: "index", op: "add", doc: "apiKey", terms: ["alpha"] })));
    lines.push(attempt("bad-terms", () => invertedIndex({ name: "index", op: "add", doc: "doc2", terms: [] })));
    lines.push(attempt("duplicate-terms", () => invertedIndex({ name: "index", op: "search", terms: ["alpha", "alpha"] })));
    lines.push(attempt("doc-on-search", () => invertedIndex({ name: "index", op: "search", terms: ["alpha"], doc: "doc9" })));
    lines.push(attempt("terms-on-status", () => invertedIndex({ name: "index", op: "status", terms: ["alpha"] })));
    lines.push(attempt("secret-name", () => invertedIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => invertedIndex({ name: "index", op: "status", password: "x" } as unknown as InvertedIndexSpec)));
    lines.push(attempt("unknown-field", () => invertedIndex({ name: "index", op: "status", retries: 3 } as unknown as InvertedIndexSpec)));
    lines.push(`clean ${describe(invertedIndex({ name: "index", op: "search", terms: ["alpha"] }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc1", terms: ["alpha"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<InvertedIndexSpec, InvertedIndexResult>("invertedIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<InvertedIndexSpec, InvertedIndexResult>("invertedIndex", { name: "index", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-terms-garbage", () =>
      trap<InvertedIndexSpec, InvertedIndexResult>("invertedIndex", { name: "index", op: "add", doc: "doc2", terms: "alpha" })));
    lines.push(`clean ${describe(invertedIndex({ name: "index", op: "search", terms: ["alpha"] }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc1", terms: ["alpha", "beta"] })));
    const g = gate({ question: "finish inverted-index?" });
    lines.push(describe(invertedIndex({ name: "index", op: "add", doc: "doc2", terms: ["beta"] })));
    const status = invertedIndex({ name: "index", op: "search", terms: ["beta"] });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
