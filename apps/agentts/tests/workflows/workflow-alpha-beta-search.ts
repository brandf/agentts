// alpha-beta-search trap test workflow (PM
// 2026-12-23w slice 2). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  alphaBetaSearch,
  type AlphaBetaSearchResult,
  type AlphaBetaSearchSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface AlphaBetaSearchInput { mode: string; label: string }
export interface AlphaBetaSearchOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: AlphaBetaSearchResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:searches=${r.searches.join(";") || "-"}`;
}

export default function run(
  input: AlphaBetaSearchInput,
): AlphaBetaSearchOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(alphaBetaSearch({ name: "main", op: "configure", depth: 3, values: [3, 5, 6, 9, 1, 2, 0, -1] })));
    lines.push(describe(alphaBetaSearch({ name: "main", op: "search" })));
    lines.push(describe(alphaBetaSearch({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(alphaBetaSearch({ name: "main", op: "configure", depth: 3, values: [3, 5, 6, 9, 1, 2, 0, -1] })));
    lines.push(attempt("bad-op", () => alphaBetaSearch({ name: "main", op: "peek" } as unknown as AlphaBetaSearchSpec)));
    lines.push(attempt("reconfigure", () => alphaBetaSearch({ name: "main", op: "configure", depth: 1, values: [1, 2] })));
    lines.push(attempt("search-before-configure", () => alphaBetaSearch({ name: "fresh", op: "search" })));
    lines.push(attempt("empty-values", () => alphaBetaSearch({ name: "other", op: "configure", depth: 2, values: [] })));
    lines.push(attempt("bad-leaves", () => alphaBetaSearch({ name: "other", op: "configure", depth: 2, values: [1, 2, 3] })));
    lines.push(attempt("depth-on-search", () => alphaBetaSearch({ name: "main", op: "search", depth: 2 })));
    lines.push(attempt("secret-name", () => alphaBetaSearch({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => alphaBetaSearch({ name: "main", op: "status", password: "x" } as unknown as AlphaBetaSearchSpec)));
    lines.push(attempt("unknown-field", () => alphaBetaSearch({ name: "main", op: "status", retries: 3 } as unknown as AlphaBetaSearchSpec)));

    lines.push(`clean ${describe(alphaBetaSearch({ name: "main", op: "search" }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(alphaBetaSearch({ name: "main", op: "configure", depth: 3, values: [3, 5, 6, 9, 1, 2, 0, -1] })));
    lines.push(attempt("direct-garbage", () =>
      trap<AlphaBetaSearchSpec, AlphaBetaSearchResult>("alphaBetaSearch", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<AlphaBetaSearchSpec, AlphaBetaSearchResult>("alphaBetaSearch", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-values", () =>
      trap<AlphaBetaSearchSpec, AlphaBetaSearchResult>("alphaBetaSearch", { name: "other", op: "configure", depth: 2, values: "many" })));
    lines.push(`clean ${describe(alphaBetaSearch({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(alphaBetaSearch({ name: "main", op: "configure", depth: 3, values: [3, 5, 6, 9, 1, 2, 0, -1] })));
    const g = gate({ question: "finish alpha-beta-search?" });
    const status = alphaBetaSearch({ name: "main", op: "search" });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
