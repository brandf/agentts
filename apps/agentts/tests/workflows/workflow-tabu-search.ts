// tabu-search trap test workflow (PM
// 2026-12-24n slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  tabuSearch,
  type TabuSearchResult,
  type TabuSearchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface TabuSearchInput { mode: string; label: string }
export interface TabuSearchOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: TabuSearchResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: TabuSearchInput,
): TabuSearchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(tabuSearch({ name: "main", op: "configure", weights: [[0, 3, 1, 4, 2], [3, 0, 5, 1, 3], [1, 5, 0, 2, 4], [4, 1, 2, 0, 3], [2, 3, 4, 3, 0]], initial: [0, 0, 0, 0, 0], tenure: 2, iterations: 10 })));
    lines.push(describe(tabuSearch({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(tabuSearch({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(tabuSearch({ name: "main", op: "configure", weights: [[0, 3, 1, 4, 2], [3, 0, 5, 1, 3], [1, 5, 0, 2, 4], [4, 1, 2, 0, 3], [2, 3, 4, 3, 0]], initial: [0, 0, 0, 0, 0], tenure: 2, iterations: 10 })));
    lines.push(attempt("bad-op", () => tabuSearch({ name: "main", op: "peek" } as unknown as TabuSearchSpec)));
    lines.push(attempt("reconfigure", () => tabuSearch({ name: "main", op: "configure", weights: [[0, 3, 1, 4, 2], [3, 0, 5, 1, 3], [1, 5, 0, 2, 4], [4, 1, 2, 0, 3], [2, 3, 4, 3, 0]], initial: [0, 0, 0, 0, 0], tenure: 2, iterations: 10 })));
    lines.push(attempt("query-before-configure", () => tabuSearch({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-weights", () => tabuSearch({ name: "other", op: "configure", weights: [[0, 1], [2, 0]], initial: [0, 0], tenure: 2, iterations: 5 } as unknown as TabuSearchSpec)));
    lines.push(attempt("bad-initial", () => tabuSearch({ name: "other", op: "configure", weights: [[0, 1], [1, 0]], initial: [0, 2], tenure: 2, iterations: 5 } as unknown as TabuSearchSpec)));
    lines.push(attempt("bad-probe", () => tabuSearch({ name: "main", op: "query", probe: 0 } as unknown as TabuSearchSpec)));
    lines.push(attempt("weights-on-query", () => tabuSearch({ name: "main", op: "query", weights: [[0, 1], [1, 0]], probe: 1 } as unknown as TabuSearchSpec)));
    lines.push(attempt("secret-name", () => tabuSearch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => tabuSearch({ name: "main", op: "status", password: "x" } as unknown as TabuSearchSpec)));
    lines.push(attempt("unknown-field", () => tabuSearch({ name: "main", op: "status", retries: 3 } as unknown as TabuSearchSpec)));
    lines.push(`clean ${describe(tabuSearch({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(tabuSearch({ name: "main", op: "configure", weights: [[0, 3, 1, 4, 2], [3, 0, 5, 1, 3], [1, 5, 0, 2, 4], [4, 1, 2, 0, 3], [2, 3, 4, 3, 0]], initial: [0, 0, 0, 0, 0], tenure: 2, iterations: 10 })));
    lines.push(attempt("direct-garbage", () =>
      trap<TabuSearchSpec, TabuSearchResult>("tabuSearch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<TabuSearchSpec, TabuSearchResult>("tabuSearch", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<TabuSearchSpec, TabuSearchResult>("tabuSearch", { name: "other", op: "configure", weights: [[0, 1], [1, 0]], initial: [0, 0], tenure: 2, iterations: 0 })));
    lines.push(`clean ${describe(tabuSearch({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(tabuSearch({ name: "main", op: "configure", weights: [[0, 3, 1, 4, 2], [3, 0, 5, 1, 3], [1, 5, 0, 2, 4], [4, 1, 2, 0, 3], [2, 3, 4, 3, 0]], initial: [0, 0, 0, 0, 0], tenure: 2, iterations: 10 })));
    const g = gate({ question: "finish tabu-search?" });
    const status = tabuSearch({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
