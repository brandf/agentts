// wilcoxon-signed-rank trap test workflow (PM
// 2026-12-24o slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  wilcoxonSignedRank,
  type WilcoxonSignedRankResult,
  type WilcoxonSignedRankSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WilcoxonSignedRankInput { mode: string; label: string }
export interface WilcoxonSignedRankOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WilcoxonSignedRankResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WilcoxonSignedRankInput,
): WilcoxonSignedRankOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(wilcoxonSignedRank({ name: "main", op: "configure", before: [5, 7, 6, 8, 5, 9, 7, 6], after: [7, 7, 9, 8, 8, 12, 6, 10] })));
    lines.push(describe(wilcoxonSignedRank({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(wilcoxonSignedRank({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(wilcoxonSignedRank({ name: "main", op: "configure", before: [5, 7, 6, 8, 5, 9, 7, 6], after: [7, 7, 9, 8, 8, 12, 6, 10] })));
    lines.push(attempt("bad-op", () => wilcoxonSignedRank({ name: "main", op: "peek" } as unknown as WilcoxonSignedRankSpec)));
    lines.push(attempt("reconfigure", () => wilcoxonSignedRank({ name: "main", op: "configure", before: [5, 7, 6, 8, 5, 9, 7, 6], after: [7, 7, 9, 8, 8, 12, 6, 10] })));
    lines.push(attempt("query-before-configure", () => wilcoxonSignedRank({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-before", () => wilcoxonSignedRank({ name: "other", op: "configure", before: [1], after: [2] } as unknown as WilcoxonSignedRankSpec)));
    lines.push(attempt("bad-after", () => wilcoxonSignedRank({ name: "other", op: "configure", before: [1, 2, 3], after: [1, 2, 3] } as unknown as WilcoxonSignedRankSpec)));
    lines.push(attempt("bad-probe", () => wilcoxonSignedRank({ name: "main", op: "query", probe: 0 } as unknown as WilcoxonSignedRankSpec)));
    lines.push(attempt("before-on-query", () => wilcoxonSignedRank({ name: "main", op: "query", before: [1, 2, 3], probe: 1 } as unknown as WilcoxonSignedRankSpec)));
    lines.push(attempt("secret-name", () => wilcoxonSignedRank({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => wilcoxonSignedRank({ name: "main", op: "status", password: "x" } as unknown as WilcoxonSignedRankSpec)));
    lines.push(attempt("unknown-field", () => wilcoxonSignedRank({ name: "main", op: "status", retries: 3 } as unknown as WilcoxonSignedRankSpec)));
    lines.push(`clean ${describe(wilcoxonSignedRank({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(wilcoxonSignedRank({ name: "main", op: "configure", before: [5, 7, 6, 8, 5, 9, 7, 6], after: [7, 7, 9, 8, 8, 12, 6, 10] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WilcoxonSignedRankSpec, WilcoxonSignedRankResult>("wilcoxonSignedRank", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WilcoxonSignedRankSpec, WilcoxonSignedRankResult>("wilcoxonSignedRank", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-after", () =>
      trap<WilcoxonSignedRankSpec, WilcoxonSignedRankResult>("wilcoxonSignedRank", { name: "other", op: "configure", before: [1, 2, 3], after: [2, 3] })));
    lines.push(`clean ${describe(wilcoxonSignedRank({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(wilcoxonSignedRank({ name: "main", op: "configure", before: [5, 7, 6, 8, 5, 9, 7, 6], after: [7, 7, 9, 8, 8, 12, 6, 10] })));
    const g = gate({ question: "finish wilcoxon-signed-rank?" });
    const status = wilcoxonSignedRank({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
