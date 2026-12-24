// cartesian-tree trap test workflow (PM
// 2026-12-24d slice 3). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  cartesianTree,
  type CartesianTreeResult,
  type CartesianTreeSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CartesianTreeInput { mode: string; label: string }
export interface CartesianTreeOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CartesianTreeResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CartesianTreeInput,
): CartesianTreeOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(cartesianTree({ name: "main", op: "configure", values: [5, 2, 8, 1, 9, 3, 7] })));
    lines.push(describe(cartesianTree({ name: "main", op: "query", target: 9 })));
    lines.push(describe(cartesianTree({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(cartesianTree({ name: "main", op: "configure", values: [5, 2, 8, 1, 9, 3, 7] })));
    lines.push(attempt("bad-op", () => cartesianTree({ name: "main", op: "peek" } as unknown as CartesianTreeSpec)));
    lines.push(attempt("reconfigure", () => cartesianTree({ name: "main", op: "configure", values: [1, 2] })));
    lines.push(attempt("query-before-configure", () => cartesianTree({ name: "fresh", op: "query", target: 9 })));
    lines.push(attempt("bad-values", () => cartesianTree({ name: "other", op: "configure", values: [1.5, 2] })));
    lines.push(attempt("duplicate-values", () => cartesianTree({ name: "other", op: "configure", values: [3, 3] })));
    lines.push(attempt("unknown-target", () => cartesianTree({ name: "main", op: "query", target: 42 })));
    lines.push(attempt("bad-target", () => cartesianTree({ name: "main", op: "query", target: "x" } as unknown as CartesianTreeSpec)));
    lines.push(attempt("values-on-query", () => cartesianTree({ name: "main", op: "query", values: [1, 2], target: 9 })));
    lines.push(attempt("secret-name", () => cartesianTree({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => cartesianTree({ name: "main", op: "status", password: "x" } as unknown as CartesianTreeSpec)));
    lines.push(attempt("unknown-field", () => cartesianTree({ name: "main", op: "status", retries: 3 } as unknown as CartesianTreeSpec)));
    lines.push(`clean ${describe(cartesianTree({ name: "main", op: "query", target: 9 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(cartesianTree({ name: "main", op: "configure", values: [5, 2, 8, 1, 9, 3, 7] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CartesianTreeSpec, CartesianTreeResult>("cartesianTree", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CartesianTreeSpec, CartesianTreeResult>("cartesianTree", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-unknown-target", () =>
      trap<CartesianTreeSpec, CartesianTreeResult>("cartesianTree", { name: "main", op: "query", target: 42 })));
    lines.push(`clean ${describe(cartesianTree({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(cartesianTree({ name: "main", op: "configure", values: [5, 2, 8, 1, 9, 3, 7] })));
    const g = gate({ question: "finish cartesian-tree?" });
    const status = cartesianTree({ name: "main", op: "query", target: 9 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
