// Bloom-filter trap test workflow (PM
// 2026-12-23j slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bloomFilter,
  type BloomFilterResult,
  type BloomFilterSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BloomFilterInput { mode: string; label: string }
export interface BloomFilterOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function fmt(v: number | null): string {
  return v === null ? "null" : v.toFixed(2);
}
function describe(r: BloomFilterResult): string {
  return `${r.name}:${r.op}:${r.status}:item=${r.item}:items=${r.items}:setBits=${r.setBits}`;
}

export default function run(
  input: BloomFilterInput,
): BloomFilterOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bloomFilter({ name: "seen", op: "add", item: "alpha" })));
    lines.push(describe(bloomFilter({ name: "seen", op: "add", item: "beta" })));
    lines.push(describe(bloomFilter({ name: "seen", op: "check", item: "alpha" })));
    lines.push(describe(bloomFilter({ name: "seen", op: "check", item: "gamma" })));
    lines.push(describe(bloomFilter({ name: "seen", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bloomFilter({ name: "seen", op: "add", item: "alpha" })));
    lines.push(attempt("bad-op", () => bloomFilter(
      { name: "seen", op: "peek" } as unknown as BloomFilterSpec)));
    lines.push(attempt("add-missing-item", () => bloomFilter({ name: "seen", op: "add" })));
    lines.push(attempt("check-empty-item", () => bloomFilter({ name: "seen", op: "check", item: "" })));
    lines.push(attempt("item-on-status", () => bloomFilter({ name: "seen", op: "status", item: "alpha" })));
    lines.push(attempt("secret-name", () => bloomFilter({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bloomFilter(
      { name: "seen", op: "status", password: "x" } as unknown as BloomFilterSpec)));
    lines.push(attempt("unknown-field", () => bloomFilter(
      { name: "seen", op: "status", retries: 3 } as unknown as BloomFilterSpec)));
    lines.push(`clean ${describe(bloomFilter({ name: "seen", op: "check", item: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bloomFilter({ name: "seen", op: "add", item: "alpha" })));
    lines.push(attempt("direct-garbage", () =>
      trap<BloomFilterSpec, BloomFilterResult>("bloomFilter", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BloomFilterSpec, BloomFilterResult>("bloomFilter", { name: "seen", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-missing-item", () =>
      trap<BloomFilterSpec, BloomFilterResult>("bloomFilter", { name: "seen", op: "add" })));
    lines.push(`clean ${describe(bloomFilter({ name: "seen", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bloomFilter({ name: "seen", op: "add", item: "alpha" })));
    const g = gate({ question: "finish bloom-filter?" });
    lines.push(describe(bloomFilter({ name: "seen", op: "add", item: "beta" })));
    const status = bloomFilter({ name: "seen", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
