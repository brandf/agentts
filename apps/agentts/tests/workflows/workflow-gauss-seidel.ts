// gauss-seidel trap test workflow (PM
// 2026-12-24j slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  gaussSeidel,
  type GaussSeidelResult,
  type GaussSeidelSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface GaussSeidelInput { mode: string; label: string }
export interface GaussSeidelOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: GaussSeidelResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: GaussSeidelInput,
): GaussSeidelOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(gaussSeidel({ name: "main", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 25 })));
    lines.push(describe(gaussSeidel({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(gaussSeidel({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(gaussSeidel({ name: "main", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 25 })));
    lines.push(attempt("bad-op", () => gaussSeidel({ name: "main", op: "peek" } as unknown as GaussSeidelSpec)));
    lines.push(attempt("reconfigure", () => gaussSeidel({ name: "main", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 25 })));
    lines.push(attempt("query-before-configure", () => gaussSeidel({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => gaussSeidel({ name: "other", op: "configure", matrix: [[5, 2], [1]], rhs: [7, 6], iterations: 25 } as unknown as GaussSeidelSpec)));
    lines.push(attempt("zero-diagonal", () => gaussSeidel({ name: "other", op: "configure", matrix: [[0, 2], [1, 4]], rhs: [7, 6], iterations: 25 } as unknown as GaussSeidelSpec)));
    lines.push(attempt("bad-rhs", () => gaussSeidel({ name: "other", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7], iterations: 25 } as unknown as GaussSeidelSpec)));
    lines.push(attempt("bad-iterations", () => gaussSeidel({ name: "other", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 0 } as unknown as GaussSeidelSpec)));
    lines.push(attempt("bad-probe", () => gaussSeidel({ name: "main", op: "query", probe: 0 } as unknown as GaussSeidelSpec)));
    lines.push(attempt("matrix-on-query", () => gaussSeidel({ name: "main", op: "query", matrix: [[5, 2], [1, 4]], probe: 1 } as unknown as GaussSeidelSpec)));
    lines.push(attempt("secret-name", () => gaussSeidel({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => gaussSeidel({ name: "main", op: "status", password: "x" } as unknown as GaussSeidelSpec)));
    lines.push(attempt("unknown-field", () => gaussSeidel({ name: "main", op: "status", retries: 3 } as unknown as GaussSeidelSpec)));
    lines.push(`clean ${describe(gaussSeidel({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(gaussSeidel({ name: "main", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 25 })));
    lines.push(attempt("direct-garbage", () =>
      trap<GaussSeidelSpec, GaussSeidelResult>("gaussSeidel", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<GaussSeidelSpec, GaussSeidelResult>("gaussSeidel", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-zero-diagonal", () =>
      trap<GaussSeidelSpec, GaussSeidelResult>("gaussSeidel", { name: "other", op: "configure", matrix: [[0, 2], [1, 4]], rhs: [7, 6], iterations: 25 })));
    lines.push(`clean ${describe(gaussSeidel({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(gaussSeidel({ name: "main", op: "configure", matrix: [[5, 2], [1, 4]], rhs: [7, 6], iterations: 25 })));
    const g = gate({ question: "finish gauss-seidel?" });
    const status = gaussSeidel({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
