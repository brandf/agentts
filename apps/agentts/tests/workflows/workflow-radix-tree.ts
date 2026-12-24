// radix-tree trap test workflow (PM
// 2026-12-24d slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  radixTree,
  type RadixTreeResult,
  type RadixTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RadixTreeInput { mode: string; label: string }
export interface RadixTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RadixTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RadixTreeInput,
): RadixTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(radixTree({ name: "main", op: "configure", keys: ["apple", "app", "application", "apply", "banana", "band", "can", "cane"] })));
    lines.push(describe(radixTree({ name: "main", op: "query", prefix: "appl" })));
    lines.push(describe(radixTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(radixTree({ name: "main", op: "configure", keys: ["apple", "app", "application", "apply", "banana", "band", "can", "cane"] })));
    lines.push(attempt("bad-op", () => radixTree({ name: "main", op: "peek" } as unknown as RadixTreeSpec)));
    lines.push(attempt("reconfigure", () => radixTree({ name: "main", op: "configure", keys: ["aa", "bb"] })));
    lines.push(attempt("query-before-configure", () => radixTree({ name: "fresh", op: "query", prefix: "appl" })));
    lines.push(attempt("bad-key", () => radixTree({ name: "other", op: "configure", keys: ["Apple", "banana"] })));
    lines.push(attempt("duplicate-key", () => radixTree({ name: "other", op: "configure", keys: ["apple", "apple"] })));
    lines.push(attempt("unknown-prefix", () => radixTree({ name: "main", op: "query", prefix: "zzz" })));
    lines.push(attempt("bad-prefix", () => radixTree({ name: "main", op: "query", prefix: "" })));
    lines.push(attempt("keys-on-query", () => radixTree({ name: "main", op: "query", keys: ["aa", "bb"], prefix: "appl" })));
    lines.push(attempt("secret-name", () => radixTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => radixTree({ name: "main", op: "status", password: "x" } as unknown as RadixTreeSpec)));
    lines.push(attempt("unknown-field", () => radixTree({ name: "main", op: "status", retries: 3 } as unknown as RadixTreeSpec)));
    lines.push(`clean ${describe(radixTree({ name: "main", op: "query", prefix: "appl" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(radixTree({ name: "main", op: "configure", keys: ["apple", "app", "application", "apply", "banana", "band", "can", "cane"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RadixTreeSpec, RadixTreeResult>("radixTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RadixTreeSpec, RadixTreeResult>("radixTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-unknown-prefix", () =>
      trap<RadixTreeSpec, RadixTreeResult>("radixTree", { name: "main", op: "query", prefix: "zzz" })));
    lines.push(`clean ${describe(radixTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(radixTree({ name: "main", op: "configure", keys: ["apple", "app", "application", "apply", "banana", "band", "can", "cane"] })));
    const g = gate({ question: "finish radix-tree?" });
    const status = radixTree({ name: "main", op: "query", prefix: "appl" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
