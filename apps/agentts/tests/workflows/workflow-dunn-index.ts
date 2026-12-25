// dunn-index trap test workflow (PM 2026-12-25l slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  dunnIndex,
  type DunnIndexResult,
  type DunnIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface DunnIndexInput { mode: string; label: string }
export interface DunnIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: DunnIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: DunnIndexInput,
): DunnIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(dunnIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(describe(dunnIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(dunnIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(dunnIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => dunnIndex({ name: "main", op: "peek" } as unknown as DunnIndexSpec)));
    lines.push(attempt("reconfigure", () => dunnIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => dunnIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => dunnIndex({ name: "other", op: "configure", points: [[0]], labels: [1, 1, 2, 2, 3, 3] } as unknown as DunnIndexSpec)));
    lines.push(attempt("bad-labels", () => dunnIndex({ name: "other", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1] } as unknown as DunnIndexSpec)));
    lines.push(attempt("bad-probe", () => dunnIndex({ name: "main", op: "query", probe: 0 } as unknown as DunnIndexSpec)));
    lines.push(attempt("points-on-query", () => dunnIndex({ name: "main", op: "query", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], probe: 1 } as unknown as DunnIndexSpec)));
    lines.push(attempt("secret-name", () => dunnIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => dunnIndex({ name: "main", op: "status", password: "x" } as unknown as DunnIndexSpec)));
    lines.push(attempt("unknown-field", () => dunnIndex({ name: "main", op: "status", retries: 3 } as unknown as DunnIndexSpec)));
    lines.push(`clean ${describe(dunnIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(dunnIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<DunnIndexSpec, DunnIndexResult>("dunnIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<DunnIndexSpec, DunnIndexResult>("dunnIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-labels", () =>
      trap<DunnIndexSpec, DunnIndexResult>("dunnIndex", { name: "other", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1] })));
    lines.push(`clean ${describe(dunnIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(dunnIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    const g = gate({ question: "finish dunn-index?" });
    const status = dunnIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
