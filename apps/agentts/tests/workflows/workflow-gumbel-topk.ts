// gumbel-topk trap test workflow (PM
// 2026-12-24g slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gumbelTopk,
  type GumbelTopkResult,
  type GumbelTopkSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GumbelTopkInput { mode: string; label: string }
export interface GumbelTopkOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GumbelTopkResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GumbelTopkInput,
): GumbelTopkOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gumbelTopk({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], weights: [1, 2, 3, 4, 5, 6], seed: 42 })));
    lines.push(describe(gumbelTopk({ name: "main", op: "query", k: 3 })));
    lines.push(describe(gumbelTopk({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gumbelTopk({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], weights: [1, 2, 3, 4, 5, 6], seed: 42 })));
    lines.push(attempt("bad-op", () => gumbelTopk({ name: "main", op: "peek" } as unknown as GumbelTopkSpec)));
    lines.push(attempt("reconfigure", () => gumbelTopk({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], weights: [1, 2, 3, 4, 5, 6], seed: 42 })));
    lines.push(attempt("query-before-configure", () => gumbelTopk({ name: "fresh", op: "query", k: 3 })));
    lines.push(attempt("bad-items", () => gumbelTopk({ name: "other", op: "configure", items: ["alpha", "alpha"], weights: [1, 2], seed: 42 })));
    lines.push(attempt("bad-weights", () => gumbelTopk({ name: "other", op: "configure", items: ["alpha", "beta"], weights: [1, 0], seed: 42 })));
    lines.push(attempt("bad-seed", () => gumbelTopk({ name: "other", op: "configure", items: ["alpha", "beta"], weights: [1, 2], seed: -1 })));
    lines.push(attempt("bad-k", () => gumbelTopk({ name: "main", op: "query", k: 7 })));
    lines.push(attempt("items-on-query", () => gumbelTopk({ name: "main", op: "query", items: ["alpha", "beta"], k: 3 })));
    lines.push(attempt("secret-name", () => gumbelTopk({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gumbelTopk({ name: "main", op: "status", password: "x" } as unknown as GumbelTopkSpec)));
    lines.push(attempt("unknown-field", () => gumbelTopk({ name: "main", op: "status", retries: 3 } as unknown as GumbelTopkSpec)));
    lines.push(`clean ${describe(gumbelTopk({ name: "main", op: "query", k: 3 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gumbelTopk({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], weights: [1, 2, 3, 4, 5, 6], seed: 42 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GumbelTopkSpec, GumbelTopkResult>("gumbelTopk", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GumbelTopkSpec, GumbelTopkResult>("gumbelTopk", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<GumbelTopkSpec, GumbelTopkResult>("gumbelTopk", { name: "other", op: "configure", items: ["alpha", "beta"], weights: [1, 2], seed: -1 })));
    lines.push(`clean ${describe(gumbelTopk({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gumbelTopk({ name: "main", op: "configure", items: ["alpha", "beta", "gamma", "delta", "epsilon", "zeta"], weights: [1, 2, 3, 4, 5, 6], seed: 42 })));
    const g = gate({ question: "finish gumbel-topk?" });
    const status = gumbelTopk({ name: "main", op: "query", k: 3 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
