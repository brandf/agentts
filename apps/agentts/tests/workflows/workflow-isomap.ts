// isomap trap test workflow (PM
// 2026-12-24q slice 5). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  isomap,
  type IsomapResult,
  type IsomapSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface IsomapInput { mode: string; label: string }
export interface IsomapOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: IsomapResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: IsomapInput,
): IsomapOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(isomap({ name: "main", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })));
    lines.push(describe(isomap({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(isomap({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(isomap({ name: "main", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })));
    lines.push(attempt("bad-op", () => isomap({ name: "main", op: "peek" } as unknown as IsomapSpec)));
    lines.push(attempt("reconfigure", () => isomap({ name: "main", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })));
    lines.push(attempt("query-before-configure", () => isomap({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => isomap({ name: "other", op: "configure", points: [[0, 0], [1]], neighbors: 3, dimensions: 2 } as unknown as IsomapSpec)));
    lines.push(attempt("bad-neighbors", () => isomap({ name: "other", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 0, dimensions: 2 } as unknown as IsomapSpec)));
    lines.push(attempt("bad-probe", () => isomap({ name: "main", op: "query", probe: 0 } as unknown as IsomapSpec)));
    lines.push(attempt("points-on-query", () => isomap({ name: "main", op: "query", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], probe: 1 } as unknown as IsomapSpec)));
    lines.push(attempt("secret-name", () => isomap({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => isomap({ name: "main", op: "status", password: "x" } as unknown as IsomapSpec)));
    lines.push(attempt("unknown-field", () => isomap({ name: "main", op: "status", retries: 3 } as unknown as IsomapSpec)));
    lines.push(`clean ${describe(isomap({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(isomap({ name: "main", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })));
    lines.push(attempt("direct-garbage", () =>
      trap<IsomapSpec, IsomapResult>("isomap", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<IsomapSpec, IsomapResult>("isomap", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-dimensions", () =>
      trap<IsomapSpec, IsomapResult>("isomap", { name: "other", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 0 })));
    lines.push(`clean ${describe(isomap({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(isomap({ name: "main", op: "configure", points: [[0, 0], [1, 0.2], [2, 0.8], [3, 1.8], [4, 3.2], [5, 5], [6, 7.2], [7, 9.8]], neighbors: 3, dimensions: 2 })));
    const g = gate({ question: "finish isomap?" });
    const status = isomap({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
