// tarjan-scc trap test workflow (PM
// 2026-12-23r slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tarjanScc,
  type TarjanSccResult,
  type TarjanSccSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TarjanSccInput { mode: string; label: string }
export interface TarjanSccOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TarjanSccResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:edges=${r.edges.join(";") || "-"}:components=${r.components.join(";") || "-"}`;
}

export default function run(
  input: TarjanSccInput,
): TarjanSccOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "b", to: "c" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "c", to: "a" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "c", to: "d" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "d", to: "e" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "e", to: "d" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "f", to: "g" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "components" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "b", to: "a" })));
    lines.push(attempt("bad-op", () => tarjanScc({ name: "deps", op: "peek" } as unknown as TarjanSccSpec)));
    lines.push(attempt("self-edge", () => tarjanScc({ name: "deps", op: "add-edge", from: "a", to: "a" })));
    lines.push(attempt("duplicate-edge", () => tarjanScc({ name: "deps", op: "add-edge", from: "a", to: "b" })));
    lines.push(attempt("components-empty", () => tarjanScc({ name: "fresh", op: "components" })));
    lines.push(attempt("from-on-components", () => tarjanScc({ name: "deps", op: "components", from: "a" })));
    lines.push(attempt("bad-from", () => tarjanScc({ name: "deps", op: "add-edge", from: "1bad", to: "c" })));
    lines.push(attempt("secret-name", () => tarjanScc({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tarjanScc({ name: "deps", op: "status", password: "x" } as unknown as TarjanSccSpec)));
    lines.push(attempt("unknown-field", () => tarjanScc({ name: "deps", op: "status", retries: 3 } as unknown as TarjanSccSpec)));
    lines.push(`clean ${describe(tarjanScc({ name: "deps", op: "components" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "a", to: "b" })));
    lines.push(attempt("direct-garbage", () =>
      trap<TarjanSccSpec, TarjanSccResult>("tarjanScc", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TarjanSccSpec, TarjanSccResult>("tarjanScc", { name: "deps", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-from-garbage", () =>
      trap<TarjanSccSpec, TarjanSccResult>("tarjanScc", { name: "deps", op: "add-edge", from: 42, to: "c" })));
    lines.push(`clean ${describe(tarjanScc({ name: "deps", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "a", to: "b" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "b", to: "a" })));
    lines.push(describe(tarjanScc({ name: "deps", op: "add-edge", from: "b", to: "c" })));
    const g = gate({ question: "finish tarjan-scc?" });
    const status = tarjanScc({ name: "deps", op: "components" });
    lines.push(describe(status));
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
