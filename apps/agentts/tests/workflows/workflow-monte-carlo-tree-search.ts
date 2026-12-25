// monte-carlo-tree-search trap test workflow (PM
// 2026-12-24s slice 4). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  monteCarloTreeSearch,
  type MonteCarloTreeSearchResult,
  type MonteCarloTreeSearchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MonteCarloTreeSearchInput { mode: string; label: string }
export interface MonteCarloTreeSearchOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MonteCarloTreeSearchResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MonteCarloTreeSearchInput,
): MonteCarloTreeSearchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(monteCarloTreeSearch({ name: "main", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 })));
    lines.push(describe(monteCarloTreeSearch({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(monteCarloTreeSearch({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(monteCarloTreeSearch({ name: "main", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 })));
    lines.push(attempt("bad-op", () => monteCarloTreeSearch({ name: "main", op: "peek" } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("reconfigure", () => monteCarloTreeSearch({ name: "main", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 })));
    lines.push(attempt("query-before-configure", () => monteCarloTreeSearch({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-children", () => monteCarloTreeSearch({ name: "other", op: "configure", children: [[1, 2], [0], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("bad-values", () => monteCarloTreeSearch({ name: "other", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0], exploration: 1.4, iterations: 500, seed: 7 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("bad-exploration", () => monteCarloTreeSearch({ name: "other", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 0, iterations: 500, seed: 7 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("bad-iterations", () => monteCarloTreeSearch({ name: "other", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 0, seed: 7 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("bad-seed", () => monteCarloTreeSearch({ name: "other", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: -1 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("bad-probe", () => monteCarloTreeSearch({ name: "main", op: "query", probe: 0 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("children-on-query", () => monteCarloTreeSearch({ name: "main", op: "query", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], probe: 1 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("secret-name", () => monteCarloTreeSearch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => monteCarloTreeSearch({ name: "main", op: "status", password: "x" } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(attempt("unknown-field", () => monteCarloTreeSearch({ name: "main", op: "status", retries: 3 } as unknown as MonteCarloTreeSearchSpec)));
    lines.push(`clean ${describe(monteCarloTreeSearch({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(monteCarloTreeSearch({ name: "main", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MonteCarloTreeSearchSpec, MonteCarloTreeSearchResult>("monteCarloTreeSearch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MonteCarloTreeSearchSpec, MonteCarloTreeSearchResult>("monteCarloTreeSearch", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<MonteCarloTreeSearchSpec, MonteCarloTreeSearchResult>("monteCarloTreeSearch", { name: "other", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: -1 })));
    lines.push(`clean ${describe(monteCarloTreeSearch({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(monteCarloTreeSearch({ name: "main", op: "configure", children: [[1, 2, 3], [4, 5], [6, 7], [8, 9], [10, 11], [], [], [12], [], [], [], [], []], values: [0, 0, 0, 0, 0, 0.3, 0.55, 0, 0.2, 0.45, 0.9, 0.1, 0.7], exploration: 1.4, iterations: 500, seed: 7 })));
    const g = gate({ question: "finish monte-carlo-tree-search?" });
    const status = monteCarloTreeSearch({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
