// OR-set trap test workflow (PM
// 2026-12-23m slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  orSet,
  type OrSetResult,
  type OrSetSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface OrSetInput { mode: string; label: string }
export interface OrSetOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: OrSetResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}`;
}

export default function run(
  input: OrSetInput,
): OrSetOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(orSet({ name: "shared", op: "add", element: "alpha", replica: "r1" })));
    lines.push(describe(orSet({ name: "shared", op: "add", element: "beta", replica: "r1" })));
    lines.push(describe(orSet({ name: "shared", op: "remove", element: "alpha" })));
    lines.push(describe(orSet({ name: "shared", op: "merge", entries: ["alpha@r2:1"] })));
    lines.push(describe(orSet({ name: "shared", op: "merge", entries: ["!beta@r1:2", "gamma@r2:2"] })));
    lines.push(describe(orSet({ name: "shared", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(orSet({ name: "shared", op: "add", element: "alpha", replica: "r1" })));
    lines.push(attempt("bad-op", () => orSet({ name: "shared", op: "peek" } as unknown as OrSetSpec)));
    lines.push(attempt("bad-element", () => orSet({ name: "shared", op: "add", element: "apiKey", replica: "r1" })));
    lines.push(attempt("bad-replica", () => orSet({ name: "shared", op: "add", element: "beta", replica: "apiKey" })));
    lines.push(attempt("remove-unseen", () => orSet({ name: "shared", op: "remove", element: "gamma" })));
    lines.push(attempt("bad-entries", () => orSet({ name: "shared", op: "merge", entries: ["x"] })));
    lines.push(attempt("element-on-merge", () => orSet({ name: "shared", op: "merge", entries: ["beta@r2:1"], element: "beta" })));
    lines.push(attempt("entries-on-add", () => orSet({ name: "shared", op: "add", element: "beta", replica: "r1", entries: ["beta@r1:2"] })));
    lines.push(attempt("secret-name", () => orSet({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => orSet({ name: "shared", op: "status", password: "x" } as unknown as OrSetSpec)));
    lines.push(attempt("unknown-field", () => orSet({ name: "shared", op: "status", retries: 3 } as unknown as OrSetSpec)));
    lines.push(`clean ${describe(orSet({ name: "shared", op: "add", element: "beta", replica: "r1" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(orSet({ name: "shared", op: "add", element: "alpha", replica: "r1" })));
    lines.push(attempt("direct-garbage", () =>
      trap<OrSetSpec, OrSetResult>("orSet", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<OrSetSpec, OrSetResult>("orSet", { name: "shared", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-entries-garbage", () =>
      trap<OrSetSpec, OrSetResult>("orSet", { name: "shared", op: "merge", entries: "alpha" })));
    lines.push(`clean ${describe(orSet({ name: "shared", op: "remove", element: "alpha" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(orSet({ name: "shared", op: "add", element: "alpha", replica: "r1" })));
    const g = gate({ question: "finish or-set?" });
    lines.push(describe(orSet({ name: "shared", op: "remove", element: "alpha" })));
    const status = orSet({ name: "shared", op: "status" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
