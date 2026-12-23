// Retrieval trap test workflow (PM 2026-12-23d slice 1).
// Modes: basic/mock (one retrieval, hits with ids/scores),
// minscore (host-side minScore filter), cache (cache:true
// call), fail (failing retriever caught), garbage (bad
// stdout caught), hostile (battery of refused specs caught
// by name, then one clean retrieval), direct-hostile
// (direct trap() garbage caught), kill (retrieve, then slow
// exec — SIGKILL cross-shift: same hits, retriever once).
import {
  exec,
  retrieve,
  type RetrieveResult,
  type RetrieveSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RetrievalInput {
  mode: string;
  label: string;
}
export interface RetrievalOut {
  value: string;
  lines: string[];
}

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { hits?: unknown[] };
    return `${label} UNEXPECTED-OK ${JSON.stringify(r?.hits ?? r).slice(0, 80)}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}

function describe(r: RetrieveResult): string {
  return `hits=${r.hits.map((h) => `${h.id}@${h.score}`).join(",")}` +
    `:cache=${r.cacheHit}:attempts=${r.attempts}:first=${r.hits[0]?.text ?? "none"}`;
}

export default function run(input: RetrievalInput): RetrievalOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    const r = retrieve({ retriever: "docs", query: `find-${input.label}`, topK: 3 });
    return { value: `${input.mode}:${describe(r)}`, lines };
  }
  if (input.mode === "minscore") {
    const r = retrieve({ retriever: "docs", query: "find-x", topK: 3, minScore: 0.5 });
    return { value: `minscore:${describe(r)}`, lines };
  }
  if (input.mode === "cache") {
    const r = retrieve({ retriever: "counting", query: "cached-query", topK: 2, cache: true });
    return { value: `cache:${describe(r)}`, lines };
  }
  if (input.mode === "fail" || input.mode === "garbage" || input.mode === "dupes") {
    const retriever = input.mode === "fail" ? "down" : input.mode;
    lines.push(attempt(input.mode, () =>
      retrieve({ retriever, query: "anything" })));
    return { value: `${input.mode}-caught`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(attempt("unknown-retriever", () =>
      retrieve({ retriever: "ghost", query: "q" })));
    lines.push(attempt("empty-query", () =>
      retrieve({ retriever: "docs", query: "" })));
    lines.push(attempt("bad-topk", () =>
      retrieve({ retriever: "docs", query: "q", topK: 99 })));
    lines.push(attempt("bad-minscore", () =>
      retrieve({ retriever: "docs", query: "q", minScore: "high" } as unknown as RetrieveSpec)));
    lines.push(attempt("secret-retriever", () =>
      retrieve({ retriever: "apiKey", query: "q" })));
    lines.push(attempt("secret-field", () =>
      retrieve({ retriever: "docs", query: "q", password: "x" } as unknown as RetrieveSpec)));
    lines.push(attempt("unknown-field", () =>
      retrieve({ retriever: "docs", query: "q", index: "main" } as unknown as RetrieveSpec)));
    const r = retrieve({ retriever: "docs", query: "clean", topK: 3 });
    lines.push(`clean ${describe(r)}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(attempt("direct-garbage", () =>
      trap<RetrieveSpec, RetrieveResult>("retrieve", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RetrieveSpec, RetrieveResult>("retrieve", {
        retriever: "docs", query: "q", apiToken: "x",
      })));
    lines.push(attempt("direct-bad-topk", () =>
      trap<RetrieveSpec, RetrieveResult>("retrieve", {
        retriever: "docs", query: "q", topK: 0,
      })));
    const r = retrieve({ retriever: "docs", query: "clean", topK: 3 });
    lines.push(`clean ${describe(r)}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    const r = retrieve({ retriever: "counting", query: "kill-query", topK: 2 });
    lines.push(`before-kill ${describe(r)}`);
    const slow = exec({ cmd: "sh", args: ["-c", "sleep 8; printf slow-done"] });
    return { value: `kill:${slow.stdout}:${describe(r)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
