// counting-bloom-filter trap test workflow (PM
// 2026-12-24f slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  countingBloomFilter,
  type CountingBloomFilterResult,
  type CountingBloomFilterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CountingBloomFilterInput { mode: string; label: string }
export interface CountingBloomFilterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CountingBloomFilterResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CountingBloomFilterInput,
): CountingBloomFilterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(countingBloomFilter({ name: "main", op: "configure", items: ["alpha", "beta", "alpha", "gamma", "beta", "alpha"], size: 16, hashes: 3 })));
    lines.push(describe(countingBloomFilter({ name: "main", op: "query", item: "alpha" })));
    lines.push(describe(countingBloomFilter({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(countingBloomFilter({ name: "main", op: "configure", items: ["alpha", "beta", "alpha", "gamma", "beta", "alpha"], size: 16, hashes: 3 })));
    lines.push(attempt("bad-op", () => countingBloomFilter({ name: "main", op: "peek" } as unknown as CountingBloomFilterSpec)));
    lines.push(attempt("reconfigure", () => countingBloomFilter({ name: "main", op: "configure", items: ["alpha", "beta", "alpha", "gamma", "beta", "alpha"], size: 16, hashes: 3 })));
    lines.push(attempt("query-before-configure", () => countingBloomFilter({ name: "fresh", op: "query", item: "alpha" })));
    lines.push(attempt("bad-items", () => countingBloomFilter({ name: "other", op: "configure", items: ["Alpha"], size: 16, hashes: 3 })));
    lines.push(attempt("bad-size", () => countingBloomFilter({ name: "other", op: "configure", items: ["alpha"], size: 2, hashes: 3 })));
    lines.push(attempt("bad-hashes", () => countingBloomFilter({ name: "other", op: "configure", items: ["alpha"], size: 16, hashes: 0 })));
    lines.push(attempt("bad-item", () => countingBloomFilter({ name: "main", op: "query", item: "Alpha!" })));
    lines.push(attempt("size-on-query", () => countingBloomFilter({ name: "main", op: "query", size: 16, item: "alpha" })));
    lines.push(attempt("secret-name", () => countingBloomFilter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => countingBloomFilter({ name: "main", op: "status", password: "x" } as unknown as CountingBloomFilterSpec)));
    lines.push(attempt("unknown-field", () => countingBloomFilter({ name: "main", op: "status", retries: 3 } as unknown as CountingBloomFilterSpec)));
    lines.push(`clean ${describe(countingBloomFilter({ name: "main", op: "query", item: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(countingBloomFilter({ name: "main", op: "configure", items: ["alpha", "beta", "alpha", "gamma", "beta", "alpha"], size: 16, hashes: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<CountingBloomFilterSpec, CountingBloomFilterResult>("countingBloomFilter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CountingBloomFilterSpec, CountingBloomFilterResult>("countingBloomFilter", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-size", () =>
      trap<CountingBloomFilterSpec, CountingBloomFilterResult>("countingBloomFilter", { name: "other", op: "configure", items: ["alpha"], size: 2, hashes: 3 })));
    lines.push(`clean ${describe(countingBloomFilter({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(countingBloomFilter({ name: "main", op: "configure", items: ["alpha", "beta", "alpha", "gamma", "beta", "alpha"], size: 16, hashes: 3 })));
    const g = gate({ question: "finish counting-bloom-filter?" });
    const status = countingBloomFilter({ name: "main", op: "query", item: "alpha" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
