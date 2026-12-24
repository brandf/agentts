// lzw-compression trap test workflow (PM
// 2026-12-24e slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  lzwCompression,
  type LzwCompressionResult,
  type LzwCompressionSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface LzwCompressionInput { mode: string; label: string }
export interface LzwCompressionOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: LzwCompressionResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: LzwCompressionInput,
): LzwCompressionOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(lzwCompression({ name: "main", op: "configure", text: "ababcbabab" })));
    lines.push(describe(lzwCompression({ name: "main", op: "query", index: 4 })));
    lines.push(describe(lzwCompression({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(lzwCompression({ name: "main", op: "configure", text: "ababcbabab" })));
    lines.push(attempt("bad-op", () => lzwCompression({ name: "main", op: "peek" } as unknown as LzwCompressionSpec)));
    lines.push(attempt("reconfigure", () => lzwCompression({ name: "main", op: "configure", text: "ababcbabab" })));
    lines.push(attempt("query-before-configure", () => lzwCompression({ name: "fresh", op: "query", index: 4 })));
    lines.push(attempt("bad-text", () => lzwCompression({ name: "other", op: "configure", text: "ABAB" })));
    lines.push(attempt("bad-index", () => lzwCompression({ name: "main", op: "query", index: 99 })));
    lines.push(attempt("text-on-query", () => lzwCompression({ name: "main", op: "query", text: "abab", index: 4 })));
    lines.push(attempt("secret-name", () => lzwCompression({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => lzwCompression({ name: "main", op: "status", password: "x" } as unknown as LzwCompressionSpec)));
    lines.push(attempt("unknown-field", () => lzwCompression({ name: "main", op: "status", retries: 3 } as unknown as LzwCompressionSpec)));
    lines.push(`clean ${describe(lzwCompression({ name: "main", op: "query", index: 4 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(lzwCompression({ name: "main", op: "configure", text: "ababcbabab" })));
    lines.push(attempt("direct-garbage", () =>
      trap<LzwCompressionSpec, LzwCompressionResult>("lzwCompression", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<LzwCompressionSpec, LzwCompressionResult>("lzwCompression", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-index", () =>
      trap<LzwCompressionSpec, LzwCompressionResult>("lzwCompression", { name: "main", op: "query", index: 99 })));
    lines.push(`clean ${describe(lzwCompression({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(lzwCompression({ name: "main", op: "configure", text: "ababcbabab" })));
    const g = gate({ question: "finish lzw-compression?" });
    const status = lzwCompression({ name: "main", op: "query", index: 4 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
