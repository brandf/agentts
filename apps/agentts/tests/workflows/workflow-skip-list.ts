// skip-list trap test workflow (PM
// 2026-12-23y slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  skipList,
  type SkipListResult,
  type SkipListSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SkipListInput { mode: string; label: string }
export interface SkipListOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SkipListResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SkipListInput,
): SkipListOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(skipList({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(describe(skipList({ name: "main", op: "search", key: 40 })));
    lines.push(describe(skipList({ name: "main", op: "search", key: 45 })));
    lines.push(describe(skipList({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(skipList({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(attempt("bad-op", () => skipList({ name: "main", op: "peek" } as unknown as SkipListSpec)));
    lines.push(attempt("reconfigure", () => skipList({ name: "main", op: "configure", keys: [1] })));
    lines.push(attempt("search-before-configure", () => skipList({ name: "fresh", op: "search", key: 10 })));
    lines.push(attempt("duplicate-key", () => skipList({ name: "other", op: "configure", keys: [10, 10] })));
    lines.push(attempt("bad-keys", () => skipList({ name: "other", op: "configure", keys: [] })));
    lines.push(attempt("bad-key", () => skipList({ name: "main", op: "search", key: 1.5 })));
    lines.push(attempt("keys-on-search", () => skipList({ name: "main", op: "search", key: 10, keys: [10] })));
    lines.push(attempt("secret-name", () => skipList({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => skipList({ name: "main", op: "status", password: "x" } as unknown as SkipListSpec)));
    lines.push(attempt("unknown-field", () => skipList({ name: "main", op: "status", retries: 3 } as unknown as SkipListSpec)));
    lines.push(`clean ${describe(skipList({ name: "main", op: "search", key: 30 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(skipList({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    lines.push(attempt("direct-garbage", () =>
      trap<SkipListSpec, SkipListResult>("skipList", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SkipListSpec, SkipListResult>("skipList", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-duplicate-key", () =>
      trap<SkipListSpec, SkipListResult>("skipList", { name: "other", op: "configure", keys: [10, 10] })));
    lines.push(`clean ${describe(skipList({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(skipList({ name: "main", op: "configure", keys: [10, 20, 30, 40, 50, 60, 70, 80] })));
    const g = gate({ question: "finish skip-list?" });
    const status = skipList({ name: "main", op: "search", key: 40 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
