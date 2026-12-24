// MVCC trap test workflow (PM
// 2026-12-23m slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  mvcc,
  type MvccResult,
  type MvccSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MvccInput { mode: string; label: string }
export interface MvccOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MvccResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: MvccInput,
): MvccOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(mvcc({ name: "store", op: "begin", tx: "tx1" })));
    lines.push(describe(mvcc({ name: "store", op: "write", tx: "tx1", key: "k", data: "alpha" })));
    lines.push(describe(mvcc({ name: "store", op: "commit", tx: "tx1" })));
    lines.push(describe(mvcc({ name: "store", op: "begin", tx: "tx2" })));
    lines.push(describe(mvcc({ name: "store", op: "begin", tx: "tx3" })));
    lines.push(describe(mvcc({ name: "store", op: "write", tx: "tx2", key: "k", data: "beta" })));
    lines.push(describe(mvcc({ name: "store", op: "commit", tx: "tx2" })));
    lines.push(describe(mvcc({ name: "store", op: "read", tx: "tx3", key: "k" })));
    lines.push(describe(mvcc({ name: "store", op: "write", tx: "tx3", key: "k", data: "gamma" })));
    lines.push(attempt("commit-conflict", () => mvcc({ name: "store", op: "commit", tx: "tx3" })));
    lines.push(describe(mvcc({ name: "store", op: "abort", tx: "tx3" })));
    lines.push(describe(mvcc({ name: "store", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(mvcc({ name: "store", op: "begin", tx: "tx1" })));
    lines.push(attempt("bad-op", () => mvcc({ name: "store", op: "peek" } as unknown as MvccSpec)));
    lines.push(attempt("bad-tx", () => mvcc({ name: "store", op: "begin", tx: "apiKey" })));
    lines.push(attempt("unknown-tx", () => mvcc({ name: "store", op: "write", tx: "tx9", key: "k", data: "alpha" })));
    lines.push(attempt("duplicate-begin", () => mvcc({ name: "store", op: "begin", tx: "tx1" })));
    lines.push(attempt("bad-data", () => mvcc({ name: "store", op: "write", tx: "tx1", key: "k", data: "apiKey" })));
    lines.push(attempt("key-on-begin", () => mvcc({ name: "store", op: "begin", tx: "tx2", key: "k" })));
    lines.push(attempt("data-on-read", () => mvcc({ name: "store", op: "read", tx: "tx1", key: "k", data: "alpha" })));
    lines.push(attempt("secret-name", () => mvcc({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => mvcc({ name: "store", op: "status", password: "x" } as unknown as MvccSpec)));
    lines.push(attempt("unknown-field", () => mvcc({ name: "store", op: "status", retries: 3 } as unknown as MvccSpec)));
    lines.push(`clean ${describe(mvcc({ name: "store", op: "write", tx: "tx1", key: "k", data: "alpha" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(mvcc({ name: "store", op: "begin", tx: "tx1" })));
    lines.push(attempt("direct-garbage", () =>
      trap<MvccSpec, MvccResult>("mvcc", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MvccSpec, MvccResult>("mvcc", { name: "store", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-tx-garbage", () =>
      trap<MvccSpec, MvccResult>("mvcc", { name: "store", op: "begin", tx: 42 })));
    lines.push(`clean ${describe(mvcc({ name: "store", op: "write", tx: "tx1", key: "k", data: "alpha" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(mvcc({ name: "store", op: "begin", tx: "tx1" })));
    lines.push(describe(mvcc({ name: "store", op: "write", tx: "tx1", key: "k", data: "alpha" })));
    const g = gate({ question: "finish mvcc?" });
    lines.push(describe(mvcc({ name: "store", op: "commit", tx: "tx1" })));
    const status = mvcc({ name: "store", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
