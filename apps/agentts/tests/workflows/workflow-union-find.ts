// Union-find trap test workflow (PM
// 2026-12-23m slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  unionFind,
  type UnionFindResult,
  type UnionFindSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface UnionFindInput { mode: string; label: string }
export interface UnionFindOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: UnionFindResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: UnionFindInput,
): UnionFindOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "a" })));
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "b" })));
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "c" })));
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "d" })));
    lines.push(describe(unionFind({ name: "sets", op: "union", element: "a", other: "b" })));
    lines.push(describe(unionFind({ name: "sets", op: "union", element: "c", other: "d" })));
    lines.push(describe(unionFind({ name: "sets", op: "union", element: "b", other: "d" })));
    lines.push(describe(unionFind({ name: "sets", op: "find", element: "d" })));
    lines.push(describe(unionFind({ name: "sets", op: "find", element: "d" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "a" })));
    lines.push(attempt("bad-op", () => unionFind({ name: "sets", op: "peek" } as unknown as UnionFindSpec)));
    lines.push(attempt("bad-element", () => unionFind({ name: "sets", op: "add", element: "apiKey" })));
    lines.push(attempt("unknown-element", () => unionFind({ name: "sets", op: "union", element: "a", other: "zzz" })));
    lines.push(attempt("unknown-find", () => unionFind({ name: "sets", op: "find", element: "zzz" })));
    lines.push(attempt("other-on-add", () => unionFind({ name: "sets", op: "add", element: "b", other: "a" })));
    lines.push(attempt("element-on-status", () => unionFind({ name: "sets", op: "status", element: "a" })));
    lines.push(attempt("secret-name", () => unionFind({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => unionFind({ name: "sets", op: "status", password: "x" } as unknown as UnionFindSpec)));
    lines.push(attempt("unknown-field", () => unionFind({ name: "sets", op: "status", retries: 3 } as unknown as UnionFindSpec)));
    lines.push(`clean ${describe(unionFind({ name: "sets", op: "add", element: "b" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "a" })));
    lines.push(attempt("direct-garbage", () =>
      trap<UnionFindSpec, UnionFindResult>("unionFind", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<UnionFindSpec, UnionFindResult>("unionFind", { name: "sets", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-element-garbage", () =>
      trap<UnionFindSpec, UnionFindResult>("unionFind", { name: "sets", op: "union", element: "a", other: 42 })));
    lines.push(`clean ${describe(unionFind({ name: "sets", op: "add", element: "b" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "a" })));
    lines.push(describe(unionFind({ name: "sets", op: "add", element: "b" })));
    const g = gate({ question: "finish union-find?" });
    lines.push(describe(unionFind({ name: "sets", op: "union", element: "a", other: "b" })));
    const status = unionFind({ name: "sets", op: "find", element: "b" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
