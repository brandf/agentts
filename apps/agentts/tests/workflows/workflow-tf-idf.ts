// tf-idf trap test workflow (PM
// 2026-12-24i slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tfIdf,
  type TfIdfResult,
  type TfIdfSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TfIdfInput { mode: string; label: string }
export interface TfIdfOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TfIdfResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TfIdfInput,
): TfIdfOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tfIdf({ name: "main", op: "configure", docs: [["cat", "sat", "mat"], ["dog", "sat"], ["cat", "dog", "cat", "bird"], ["fish", "swim"]], terms: ["cat", "sat"] })));
    lines.push(describe(tfIdf({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tfIdf({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tfIdf({ name: "main", op: "configure", docs: [["cat", "sat", "mat"], ["dog", "sat"], ["cat", "dog", "cat", "bird"], ["fish", "swim"]], terms: ["cat", "sat"] })));
    lines.push(attempt("bad-op", () => tfIdf({ name: "main", op: "peek" } as unknown as TfIdfSpec)));
    lines.push(attempt("reconfigure", () => tfIdf({ name: "main", op: "configure", docs: [["cat", "sat", "mat"], ["dog", "sat"], ["cat", "dog", "cat", "bird"], ["fish", "swim"]], terms: ["cat", "sat"] })));
    lines.push(attempt("query-before-configure", () => tfIdf({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("duplicate-docs", () => tfIdf({ name: "other", op: "configure", docs: [["cat"], ["cat"]], terms: ["cat"] })));
    lines.push(attempt("bad-docs", () => tfIdf({ name: "other", op: "configure", docs: [["cat"], []], terms: ["cat"] })));
    lines.push(attempt("bad-terms", () => tfIdf({ name: "other", op: "configure", docs: [["cat"], ["dog"]], terms: ["cat", "cat"] })));
    lines.push(attempt("bad-probe", () => tfIdf({ name: "main", op: "query", probe: 0 })));
    lines.push(attempt("docs-on-query", () => tfIdf({ name: "main", op: "query", docs: [["cat"]], probe: 1 })));
    lines.push(attempt("secret-name", () => tfIdf({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tfIdf({ name: "main", op: "status", password: "x" } as unknown as TfIdfSpec)));
    lines.push(attempt("unknown-field", () => tfIdf({ name: "main", op: "status", retries: 3 } as unknown as TfIdfSpec)));
    lines.push(`clean ${describe(tfIdf({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tfIdf({ name: "main", op: "configure", docs: [["cat", "sat", "mat"], ["dog", "sat"], ["cat", "dog", "cat", "bird"], ["fish", "swim"]], terms: ["cat", "sat"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<TfIdfSpec, TfIdfResult>("tfIdf", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TfIdfSpec, TfIdfResult>("tfIdf", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-docs", () =>
      trap<TfIdfSpec, TfIdfResult>("tfIdf", { name: "other", op: "configure", docs: [["cat"], ["cat"]], terms: ["cat"] })));
    lines.push(`clean ${describe(tfIdf({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tfIdf({ name: "main", op: "configure", docs: [["cat", "sat", "mat"], ["dog", "sat"], ["cat", "dog", "cat", "bird"], ["fish", "swim"]], terms: ["cat", "sat"] })));
    const g = gate({ question: "finish tf-idf?" });
    const status = tfIdf({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
