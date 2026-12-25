// davies-bouldin-index trap test workflow (PM 2026-12-25k slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  daviesBouldinIndex,
  type DaviesBouldinIndexResult,
  type DaviesBouldinIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DaviesBouldinIndexInput { mode: string; label: string }
export interface DaviesBouldinIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DaviesBouldinIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DaviesBouldinIndexInput,
): DaviesBouldinIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(daviesBouldinIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(describe(daviesBouldinIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(daviesBouldinIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(daviesBouldinIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => daviesBouldinIndex({ name: "main", op: "peek" } as unknown as DaviesBouldinIndexSpec)));
    lines.push(attempt("reconfigure", () => daviesBouldinIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => daviesBouldinIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => daviesBouldinIndex({ name: "other", op: "configure", points: [[0]], labels: [1, 1, 2, 2, 3, 3] } as unknown as DaviesBouldinIndexSpec)));
    lines.push(attempt("bad-labels", () => daviesBouldinIndex({ name: "other", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1] } as unknown as DaviesBouldinIndexSpec)));
    lines.push(attempt("bad-probe", () => daviesBouldinIndex({ name: "main", op: "query", probe: 0 } as unknown as DaviesBouldinIndexSpec)));
    lines.push(attempt("points-on-query", () => daviesBouldinIndex({ name: "main", op: "query", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], probe: 1 } as unknown as DaviesBouldinIndexSpec)));
    lines.push(attempt("secret-name", () => daviesBouldinIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => daviesBouldinIndex({ name: "main", op: "status", password: "x" } as unknown as DaviesBouldinIndexSpec)));
    lines.push(attempt("unknown-field", () => daviesBouldinIndex({ name: "main", op: "status", retries: 3 } as unknown as DaviesBouldinIndexSpec)));
    lines.push(`clean ${describe(daviesBouldinIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(daviesBouldinIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DaviesBouldinIndexSpec, DaviesBouldinIndexResult>("daviesBouldinIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DaviesBouldinIndexSpec, DaviesBouldinIndexResult>("daviesBouldinIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-labels", () =>
      trap<DaviesBouldinIndexSpec, DaviesBouldinIndexResult>("daviesBouldinIndex", { name: "other", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1] })));
    lines.push(`clean ${describe(daviesBouldinIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(daviesBouldinIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    const g = gate({ question: "finish davies-bouldin-index?" });
    const status = daviesBouldinIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
