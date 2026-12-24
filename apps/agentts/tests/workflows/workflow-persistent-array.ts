// persistent-array trap test workflow (PM
// 2026-12-24e slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  persistentArray,
  type PersistentArrayResult,
  type PersistentArraySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface PersistentArrayInput { mode: string; label: string }
export interface PersistentArrayOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: PersistentArrayResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: PersistentArrayInput,
): PersistentArrayOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(persistentArray({ name: "main", op: "configure", values: [5, 9, 2, 7, 11, 3, 8, 6], updates: ["2:20", "5:30", "2:21"] })));
    lines.push(describe(persistentArray({ name: "main", op: "query", version: 2, index: 5 })));
    lines.push(describe(persistentArray({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(persistentArray({ name: "main", op: "configure", values: [5, 9, 2, 7, 11, 3, 8, 6], updates: ["2:20", "5:30", "2:21"] })));
    lines.push(attempt("bad-op", () => persistentArray({ name: "main", op: "peek" } as unknown as PersistentArraySpec)));
    lines.push(attempt("reconfigure", () => persistentArray({ name: "main", op: "configure", values: [5, 9, 2, 7, 11, 3, 8, 6], updates: ["2:20", "5:30", "2:21"] })));
    lines.push(attempt("query-before-configure", () => persistentArray({ name: "fresh", op: "query", version: 2, index: 5 })));
    lines.push(attempt("bad-values", () => persistentArray({ name: "other", op: "configure", values: [1.5, 2], updates: ["0:1"] })));
    lines.push(attempt("bad-updates", () => persistentArray({ name: "other", op: "configure", values: [1, 2], updates: ["9:1"] })));
    lines.push(attempt("bad-index", () => persistentArray({ name: "main", op: "query", version: 0, index: 99 })));
    lines.push(attempt("values-on-query", () => persistentArray({ name: "main", op: "query", values: [1, 2], version: 2, index: 5 })));
    lines.push(attempt("secret-name", () => persistentArray({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => persistentArray({ name: "main", op: "status", password: "x" } as unknown as PersistentArraySpec)));
    lines.push(attempt("unknown-field", () => persistentArray({ name: "main", op: "status", retries: 3 } as unknown as PersistentArraySpec)));
    lines.push(`clean ${describe(persistentArray({ name: "main", op: "query", version: 2, index: 5 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(persistentArray({ name: "main", op: "configure", values: [5, 9, 2, 7, 11, 3, 8, 6], updates: ["2:20", "5:30", "2:21"] })));
    lines.push(attempt("direct-garbage", () =>
      trap<PersistentArraySpec, PersistentArrayResult>("persistentArray", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<PersistentArraySpec, PersistentArrayResult>("persistentArray", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-version", () =>
      trap<PersistentArraySpec, PersistentArrayResult>("persistentArray", { name: "main", op: "query", version: 99, index: 0 })));
    lines.push(`clean ${describe(persistentArray({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(persistentArray({ name: "main", op: "configure", values: [5, 9, 2, 7, 11, 3, 8, 6], updates: ["2:20", "5:30", "2:21"] })));
    const g = gate({ question: "finish persistent-array?" });
    const status = persistentArray({ name: "main", op: "query", version: 2, index: 5 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
