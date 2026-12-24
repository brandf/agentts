// wavelet-tree trap test workflow (PM
// 2026-12-24b slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  waveletTree,
  type WaveletTreeResult,
  type WaveletTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface WaveletTreeInput { mode: string; label: string }
export interface WaveletTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: WaveletTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: WaveletTreeInput,
): WaveletTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(waveletTree({ name: "main", op: "configure", values: [5, 2, 8, 2, 9, 1, 5, 3] })));
    lines.push(describe(waveletTree({ name: "main", op: "query", lo: 1, hi: 6, k: 3, target: 2 })));
    lines.push(describe(waveletTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(waveletTree({ name: "main", op: "configure", values: [5, 2, 8, 2, 9, 1, 5, 3] })));
    lines.push(attempt("bad-op", () => waveletTree({ name: "main", op: "peek" } as unknown as WaveletTreeSpec)));
    lines.push(attempt("reconfigure", () => waveletTree({ name: "main", op: "configure", values: [1] })));
    lines.push(attempt("query-before-configure", () => waveletTree({ name: "fresh", op: "query", lo: 0, hi: 0, k: 1, target: 1 })));
    lines.push(attempt("empty-values", () => waveletTree({ name: "other", op: "configure", values: [] })));
    lines.push(attempt("bad-range", () => waveletTree({ name: "main", op: "query", lo: 6, hi: 1, k: 1, target: 2 })));
    lines.push(attempt("range-past-end", () => waveletTree({ name: "main", op: "query", lo: 0, hi: 8, k: 1, target: 2 })));
    lines.push(attempt("bad-k", () => waveletTree({ name: "main", op: "query", lo: 1, hi: 6, k: 7, target: 2 })));
    lines.push(attempt("zero-k", () => waveletTree({ name: "main", op: "query", lo: 1, hi: 6, k: 0, target: 2 })));
    lines.push(attempt("values-on-query", () => waveletTree({ name: "main", op: "query", lo: 1, hi: 6, k: 3, target: 2, values: [1] })));
    lines.push(attempt("secret-name", () => waveletTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => waveletTree({ name: "main", op: "status", password: "x" } as unknown as WaveletTreeSpec)));
    lines.push(attempt("unknown-field", () => waveletTree({ name: "main", op: "status", retries: 3 } as unknown as WaveletTreeSpec)));
    lines.push(`clean ${describe(waveletTree({ name: "main", op: "query", lo: 1, hi: 6, k: 3, target: 2 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(waveletTree({ name: "main", op: "configure", values: [5, 2, 8, 2, 9, 1, 5, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<WaveletTreeSpec, WaveletTreeResult>("waveletTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<WaveletTreeSpec, WaveletTreeResult>("waveletTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-empty-values", () =>
      trap<WaveletTreeSpec, WaveletTreeResult>("waveletTree", { name: "other", op: "configure", values: [] })));
    lines.push(`clean ${describe(waveletTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(waveletTree({ name: "main", op: "configure", values: [5, 2, 8, 2, 9, 1, 5, 3] })));
    const g = gate({ question: "finish wavelet-tree?" });
    const status = waveletTree({ name: "main", op: "query", lo: 1, hi: 6, k: 3, target: 2 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
