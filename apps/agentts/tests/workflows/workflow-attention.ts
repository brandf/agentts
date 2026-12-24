// attention trap test workflow (PM
// 2026-12-24h slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  attention,
  type AttentionResult,
  type AttentionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AttentionInput { mode: string; label: string }
export interface AttentionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AttentionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AttentionInput,
): AttentionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(attention({ name: "main", op: "configure", q: [1, 0, 1], keys: [[1, 0, 0], [0, 1, 0], [1, 1, 1], [0, 0, 2]], values: [[1, 2], [3, 4], [5, 6], [7, 8]] })));
    lines.push(describe(attention({ name: "main", op: "query", probe: 3 })));
    lines.push(describe(attention({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(attention({ name: "main", op: "configure", q: [1, 0, 1], keys: [[1, 0, 0], [0, 1, 0], [1, 1, 1], [0, 0, 2]], values: [[1, 2], [3, 4], [5, 6], [7, 8]] })));
    lines.push(attempt("bad-op", () => attention({ name: "main", op: "peek" } as unknown as AttentionSpec)));
    lines.push(attempt("reconfigure", () => attention({ name: "main", op: "configure", q: [1, 0, 1], keys: [[1, 0, 0], [0, 1, 0], [1, 1, 1], [0, 0, 2]], values: [[1, 2], [3, 4], [5, 6], [7, 8]] })));
    lines.push(attempt("query-before-configure", () => attention({ name: "fresh", op: "query", probe: 3 })));
    lines.push(attempt("bad-q", () => attention({ name: "other", op: "configure", q: [], keys: [[1], [0]], values: [[1], [2]] })));
    lines.push(attempt("bad-keys", () => attention({ name: "other", op: "configure", q: [1, 0], keys: [[1], [0, 1]], values: [[1], [2]] })));
    lines.push(attempt("bad-values", () => attention({ name: "other", op: "configure", q: [1, 0], keys: [[1, 0], [0, 1]], values: [[1, 2]] })));
    lines.push(attempt("bad-probe", () => attention({ name: "main", op: "query", probe: 9 })));
    lines.push(attempt("q-on-query", () => attention({ name: "main", op: "query", q: [1, 0, 1], probe: 3 })));
    lines.push(attempt("secret-name", () => attention({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => attention({ name: "main", op: "status", password: "x" } as unknown as AttentionSpec)));
    lines.push(attempt("unknown-field", () => attention({ name: "main", op: "status", retries: 3 } as unknown as AttentionSpec)));
    lines.push(`clean ${describe(attention({ name: "main", op: "query", probe: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(attention({ name: "main", op: "configure", q: [1, 0, 1], keys: [[1, 0, 0], [0, 1, 0], [1, 1, 1], [0, 0, 2]], values: [[1, 2], [3, 4], [5, 6], [7, 8]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AttentionSpec, AttentionResult>("attention", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AttentionSpec, AttentionResult>("attention", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-q", () =>
      trap<AttentionSpec, AttentionResult>("attention", { name: "other", op: "configure", q: [], keys: [[1], [0]], values: [[1], [2]] })));
    lines.push(`clean ${describe(attention({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(attention({ name: "main", op: "configure", q: [1, 0, 1], keys: [[1, 0, 0], [0, 1, 0], [1, 1, 1], [0, 0, 2]], values: [[1, 2], [3, 4], [5, 6], [7, 8]] })));
    const g = gate({ question: "finish attention?" });
    const status = attention({ name: "main", op: "query", probe: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
