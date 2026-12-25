// elastic-net trap test workflow (PM
// 2026-12-24r slice 6). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  elasticNet,
  type ElasticNetResult,
  type ElasticNetSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface ElasticNetInput { mode: string; label: string }
export interface ElasticNetOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: ElasticNetResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: ElasticNetInput,
): ElasticNetOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(elasticNet({ name: "main", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 })));
    lines.push(describe(elasticNet({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(elasticNet({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(elasticNet({ name: "main", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 })));
    lines.push(attempt("bad-op", () => elasticNet({ name: "main", op: "peek" } as unknown as ElasticNetSpec)));
    lines.push(attempt("reconfigure", () => elasticNet({ name: "main", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 })));
    lines.push(attempt("query-before-configure", () => elasticNet({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-matrix", () => elasticNet({ name: "other", op: "configure", matrix: [[1, 0], [0]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 } as unknown as ElasticNetSpec)));
    lines.push(attempt("bad-targets", () => elasticNet({ name: "other", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2], lambda: 0.1, alpha: 0.5, iterations: 200 } as unknown as ElasticNetSpec)));
    lines.push(attempt("bad-lambda", () => elasticNet({ name: "other", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0, alpha: 0.5, iterations: 200 } as unknown as ElasticNetSpec)));
    lines.push(attempt("bad-alpha", () => elasticNet({ name: "other", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 2, iterations: 200 } as unknown as ElasticNetSpec)));
    lines.push(attempt("bad-iterations", () => elasticNet({ name: "other", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 0 } as unknown as ElasticNetSpec)));
    lines.push(attempt("bad-probe", () => elasticNet({ name: "main", op: "query", probe: 0 } as unknown as ElasticNetSpec)));
    lines.push(attempt("matrix-on-query", () => elasticNet({ name: "main", op: "query", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], probe: 1 } as unknown as ElasticNetSpec)));
    lines.push(attempt("secret-name", () => elasticNet({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => elasticNet({ name: "main", op: "status", password: "x" } as unknown as ElasticNetSpec)));
    lines.push(attempt("unknown-field", () => elasticNet({ name: "main", op: "status", retries: 3 } as unknown as ElasticNetSpec)));
    lines.push(`clean ${describe(elasticNet({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(elasticNet({ name: "main", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 })));
    lines.push(attempt("direct-garbage", () =>
      trap<ElasticNetSpec, ElasticNetResult>("elasticNet", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<ElasticNetSpec, ElasticNetResult>("elasticNet", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<ElasticNetSpec, ElasticNetResult>("elasticNet", { name: "other", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 0 })));
    lines.push(`clean ${describe(elasticNet({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(elasticNet({ name: "main", op: "configure", matrix: [[1, 0, 2], [0, 1, 1], [2, 1, 0], [1, 2, 1], [3, 0, 1], [0, 2, 2]], targets: [3, 2, 4, 5, 6, 4], lambda: 0.1, alpha: 0.5, iterations: 200 })));
    const g = gate({ question: "finish elastic-net?" });
    const status = elasticNet({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
