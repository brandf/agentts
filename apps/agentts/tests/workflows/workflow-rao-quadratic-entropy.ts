// rao-quadratic-entropy trap test workflow (sequence 2026-12-25t slice 4).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  raoQuadraticEntropy,
  type RaoQuadraticEntropyResult,
  type RaoQuadraticEntropySpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RaoQuadraticEntropyInput { mode: string; label: string }
export interface RaoQuadraticEntropyOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RaoQuadraticEntropyResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RaoQuadraticEntropyInput,
): RaoQuadraticEntropyOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(raoQuadraticEntropy({ name: "main", op: "configure", counts: [10, 20, 30], distances: [[0, 1, 2], [1, 0, 1], [2, 1, 0]] })));
    lines.push(describe(raoQuadraticEntropy({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(raoQuadraticEntropy({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(raoQuadraticEntropy({ name: "main", op: "configure", counts: [10, 20, 30], distances: [[0, 1, 2], [1, 0, 1], [2, 1, 0]] })));
    lines.push(attempt("bad-op", () => raoQuadraticEntropy({ name: "main", op: "peek" } as unknown as RaoQuadraticEntropySpec)));
    lines.push(attempt("reconfigure", () => raoQuadraticEntropy({ name: "main", op: "configure", counts: [10, 20, 30], distances: [[0, 1, 2], [1, 0, 1], [2, 1, 0]] })));
    lines.push(attempt("query-before-configure", () => raoQuadraticEntropy({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-counts", () => raoQuadraticEntropy({ name: "other", op: "configure", counts: [], distances: [[0, 1, 2], [1, 0, 1], [2, 1, 0]] } as unknown as RaoQuadraticEntropySpec)));
    lines.push(attempt("bad-distances", () => raoQuadraticEntropy({ name: "other", op: "configure", counts: [10, 20, 30], distances: [] } as unknown as RaoQuadraticEntropySpec)));
    lines.push(attempt("bad-probe", () => raoQuadraticEntropy({ name: "main", op: "query", probe: 0 } as unknown as RaoQuadraticEntropySpec)));
    lines.push(attempt("counts-on-query", () => raoQuadraticEntropy({ name: "main", op: "query", counts: [10, 20, 30], probe: 1 } as unknown as RaoQuadraticEntropySpec)));
    lines.push(attempt("secret-name", () => raoQuadraticEntropy({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => raoQuadraticEntropy({ name: "main", op: "status", password: "x" } as unknown as RaoQuadraticEntropySpec)));
    lines.push(attempt("unknown-field", () => raoQuadraticEntropy({ name: "main", op: "status", retries: 3 } as unknown as RaoQuadraticEntropySpec)));
    lines.push(`clean ${describe(raoQuadraticEntropy({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(raoQuadraticEntropy({ name: "main", op: "configure", counts: [10, 20, 30], distances: [[0, 1, 2], [1, 0, 1], [2, 1, 0]] })));
    lines.push(attempt("direct-garbage", () =>
      trap<RaoQuadraticEntropySpec, RaoQuadraticEntropyResult>("raoQuadraticEntropy", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RaoQuadraticEntropySpec, RaoQuadraticEntropyResult>("raoQuadraticEntropy", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-distances", () =>
      trap<RaoQuadraticEntropySpec, RaoQuadraticEntropyResult>("raoQuadraticEntropy", { name: "other", op: "configure", counts: [10, 20, 30], distances: [] })));
    lines.push(`clean ${describe(raoQuadraticEntropy({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(raoQuadraticEntropy({ name: "main", op: "configure", counts: [10, 20, 30], distances: [[0, 1, 2], [1, 0, 1], [2, 1, 0]] })));
    const g = gate({ question: "finish rao-quadratic-entropy?" });
    const status = raoQuadraticEntropy({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
