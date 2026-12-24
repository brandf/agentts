// Bulkhead trap test workflow (PM
// 2026-12-23l slice 1). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  bulkhead,
  type BulkheadResult,
  type BulkheadSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface BulkheadInput { mode: string; label: string }
export interface BulkheadOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: BulkheadResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: BulkheadInput,
): BulkheadOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(bulkhead({ name: "pools", op: "open", pool: "ada", capacity: 2 })));
    lines.push(describe(bulkhead({ name: "pools", op: "open", pool: "bob", capacity: 1 })));
    lines.push(describe(bulkhead({ name: "pools", op: "acquire", pool: "ada" })));
    lines.push(describe(bulkhead({ name: "pools", op: "acquire", pool: "ada" })));
    lines.push(describe(bulkhead({ name: "pools", op: "acquire", pool: "bob" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(bulkhead({ name: "pools", op: "open", pool: "ada", capacity: 1 })));
    lines.push(describe(bulkhead({ name: "pools", op: "acquire", pool: "ada" })));
    lines.push(attempt("bad-op", () => bulkhead({ name: "pools", op: "peek" } as unknown as BulkheadSpec)));
    lines.push(attempt("pool-full", () => bulkhead({ name: "pools", op: "acquire", pool: "ada" })));
    lines.push(attempt("release-unknown", () => bulkhead({ name: "pools", op: "release", pool: "bob" })));
    lines.push(attempt("reopen", () => bulkhead({ name: "pools", op: "open", pool: "ada", capacity: 3 })));
    lines.push(attempt("capacity-on-acquire", () => bulkhead({ name: "pools", op: "acquire", pool: "ada", capacity: 2 })));
    lines.push(attempt("secret-pool", () => bulkhead({ name: "pools", op: "acquire", pool: "apiKey" })));
    lines.push(attempt("secret-name", () => bulkhead({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => bulkhead({ name: "pools", op: "status", password: "x" } as unknown as BulkheadSpec)));
    lines.push(attempt("unknown-field", () => bulkhead({ name: "pools", op: "status", retries: 3 } as unknown as BulkheadSpec)));
    lines.push(`clean ${describe(bulkhead({ name: "pools", op: "release", pool: "ada" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(bulkhead({ name: "pools", op: "open", pool: "ada", capacity: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<BulkheadSpec, BulkheadResult>("bulkhead", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<BulkheadSpec, BulkheadResult>("bulkhead", { name: "pools", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-capacity-garbage", () =>
      trap<BulkheadSpec, BulkheadResult>("bulkhead", { name: "pools", op: "open", pool: "bob", capacity: "many" })));
    lines.push(`clean ${describe(bulkhead({ name: "pools", op: "acquire", pool: "ada" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(bulkhead({ name: "pools", op: "open", pool: "ada", capacity: 2 })));
    const g = gate({ question: "finish bulkhead?" });
    lines.push(describe(bulkhead({ name: "pools", op: "acquire", pool: "ada" })));
    const status = bulkhead({ name: "pools", op: "status", pool: "ada" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
