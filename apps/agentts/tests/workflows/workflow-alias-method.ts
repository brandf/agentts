// alias-method trap test workflow (PM
// 2026-12-24a slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  aliasMethod,
  type AliasMethodResult,
  type AliasMethodSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AliasMethodInput { mode: string; label: string }
export interface AliasMethodOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AliasMethodResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: AliasMethodInput,
): AliasMethodOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(aliasMethod({ name: "main", op: "configure", weights: [1, 2, 3, 4] })));
    lines.push(describe(aliasMethod({ name: "main", op: "draw", seed: 42, count: 8 })));
    lines.push(describe(aliasMethod({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(aliasMethod({ name: "main", op: "configure", weights: [1, 2, 3, 4] })));
    lines.push(attempt("bad-op", () => aliasMethod({ name: "main", op: "peek" } as unknown as AliasMethodSpec)));
    lines.push(attempt("reconfigure", () => aliasMethod({ name: "main", op: "configure", weights: [1, 1] })));
    lines.push(attempt("draw-before-configure", () => aliasMethod({ name: "fresh", op: "draw", seed: 1, count: 1 })));
    lines.push(attempt("zero-weight", () => aliasMethod({ name: "other", op: "configure", weights: [1, 0, 2] })));
    lines.push(attempt("negative-weight", () => aliasMethod({ name: "other", op: "configure", weights: [1, -2] })));
    lines.push(attempt("bad-count", () => aliasMethod({ name: "main", op: "draw", seed: 1, count: 0 })));
    lines.push(attempt("weights-on-draw", () => aliasMethod({ name: "main", op: "draw", seed: 1, count: 1, weights: [1, 1] })));
    lines.push(attempt("secret-name", () => aliasMethod({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => aliasMethod({ name: "main", op: "status", password: "x" } as unknown as AliasMethodSpec)));
    lines.push(attempt("unknown-field", () => aliasMethod({ name: "main", op: "status", retries: 3 } as unknown as AliasMethodSpec)));
    lines.push(`clean ${describe(aliasMethod({ name: "main", op: "draw", seed: 42, count: 8 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(aliasMethod({ name: "main", op: "configure", weights: [1, 2, 3, 4] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AliasMethodSpec, AliasMethodResult>("aliasMethod", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AliasMethodSpec, AliasMethodResult>("aliasMethod", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-zero-weight", () =>
      trap<AliasMethodSpec, AliasMethodResult>("aliasMethod", { name: "other", op: "configure", weights: [0, 1] })));
    lines.push(`clean ${describe(aliasMethod({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(aliasMethod({ name: "main", op: "configure", weights: [1, 2, 3, 4] })));
    const g = gate({ question: "finish alias-method?" });
    const status = aliasMethod({ name: "main", op: "draw", seed: 42, count: 8 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
