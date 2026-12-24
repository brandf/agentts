// longest-increasing-subsequence trap test workflow (PM
// 2026-12-23s slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  longestIncreasingSubsequence,
  type LongestIncreasingSubsequenceResult,
  type LongestIncreasingSubsequenceSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LongestIncreasingSubsequenceInput { mode: string; label: string }
export interface LongestIncreasingSubsequenceOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LongestIncreasingSubsequenceResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:sequence=${r.sequence.join(";") || "-"}:subsequences=${r.subsequences.join(";") || "-"}`;
}

export default function run(
  input: LongestIncreasingSubsequenceInput,
): LongestIncreasingSubsequenceOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(longestIncreasingSubsequence({ name: "metrics", op: "configure", values: [3, 1, 2, 5, 4, 6] })));
    lines.push(describe(longestIncreasingSubsequence({ name: "metrics", op: "lis" })));
    lines.push(describe(longestIncreasingSubsequence({ name: "metrics", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(longestIncreasingSubsequence({ name: "metrics", op: "configure", values: [5, 4, 3] })));
    lines.push(attempt("bad-op", () => longestIncreasingSubsequence({ name: "metrics", op: "peek" } as unknown as LongestIncreasingSubsequenceSpec)));
    lines.push(attempt("reconfigure", () => longestIncreasingSubsequence({ name: "metrics", op: "configure", values: [1, 2] })));
    lines.push(attempt("lis-before-configure", () => longestIncreasingSubsequence({ name: "fresh", op: "lis" })));
    lines.push(attempt("empty-sequence", () => longestIncreasingSubsequence({ name: "fresh", op: "configure", values: [] })));
    lines.push(attempt("values-on-lis", () => longestIncreasingSubsequence({ name: "metrics", op: "lis", values: [1] })));
    lines.push(attempt("bad-value", () => longestIncreasingSubsequence({ name: "fresh", op: "configure", values: [1, 2.5] })));
    lines.push(attempt("secret-name", () => longestIncreasingSubsequence({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => longestIncreasingSubsequence({ name: "metrics", op: "status", password: "x" } as unknown as LongestIncreasingSubsequenceSpec)));
    lines.push(attempt("unknown-field", () => longestIncreasingSubsequence({ name: "metrics", op: "status", retries: 3 } as unknown as LongestIncreasingSubsequenceSpec)));
    lines.push(`clean ${describe(longestIncreasingSubsequence({ name: "metrics", op: "lis" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(longestIncreasingSubsequence({ name: "metrics", op: "configure", values: [2, 1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<LongestIncreasingSubsequenceSpec, LongestIncreasingSubsequenceResult>("longestIncreasingSubsequence", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LongestIncreasingSubsequenceSpec, LongestIncreasingSubsequenceResult>("longestIncreasingSubsequence", { name: "metrics", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-values-garbage", () =>
      trap<LongestIncreasingSubsequenceSpec, LongestIncreasingSubsequenceResult>("longestIncreasingSubsequence", { name: "fresh", op: "configure", values: "1,2" })));
    lines.push(`clean ${describe(longestIncreasingSubsequence({ name: "metrics", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(longestIncreasingSubsequence({ name: "metrics", op: "configure", values: [1, 3, 2, 4] })));
    const g = gate({ question: "finish longest-increasing-subsequence?" });
    const status = longestIncreasingSubsequence({ name: "metrics", op: "lis" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
