// calinski-harabasz-index trap test workflow (PM 2026-12-25l slice 1).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  calinskiHarabaszIndex,
  type CalinskiHarabaszIndexResult,
  type CalinskiHarabaszIndexSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface CalinskiHarabaszIndexInput { mode: string; label: string }
export interface CalinskiHarabaszIndexOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: CalinskiHarabaszIndexResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: CalinskiHarabaszIndexInput,
): CalinskiHarabaszIndexOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(calinskiHarabaszIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(describe(calinskiHarabaszIndex({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(calinskiHarabaszIndex({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(calinskiHarabaszIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("bad-op", () => calinskiHarabaszIndex({ name: "main", op: "peek" } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(attempt("reconfigure", () => calinskiHarabaszIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("query-before-configure", () => calinskiHarabaszIndex({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => calinskiHarabaszIndex({ name: "other", op: "configure", points: [[0]], labels: [1, 1, 2, 2, 3, 3] } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(attempt("bad-labels", () => calinskiHarabaszIndex({ name: "other", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1] } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(attempt("bad-probe", () => calinskiHarabaszIndex({ name: "main", op: "query", probe: 0 } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(attempt("points-on-query", () => calinskiHarabaszIndex({ name: "main", op: "query", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], probe: 1 } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(attempt("secret-name", () => calinskiHarabaszIndex({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => calinskiHarabaszIndex({ name: "main", op: "status", password: "x" } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(attempt("unknown-field", () => calinskiHarabaszIndex({ name: "main", op: "status", retries: 3 } as unknown as CalinskiHarabaszIndexSpec)));
    lines.push(`clean ${describe(calinskiHarabaszIndex({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(calinskiHarabaszIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    lines.push(attempt("direct-garbage", () =>
      trap<CalinskiHarabaszIndexSpec, CalinskiHarabaszIndexResult>("calinskiHarabaszIndex", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<CalinskiHarabaszIndexSpec, CalinskiHarabaszIndexResult>("calinskiHarabaszIndex", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-labels", () =>
      trap<CalinskiHarabaszIndexSpec, CalinskiHarabaszIndexResult>("calinskiHarabaszIndex", { name: "other", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1] })));
    lines.push(`clean ${describe(calinskiHarabaszIndex({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(calinskiHarabaszIndex({ name: "main", op: "configure", points: [[0, 0], [0, 2], [10, 10], [10, 12], [20, 0], [20, 2]], labels: [1, 1, 2, 2, 3, 3] })));
    const g = gate({ question: "finish calinski-harabasz-index?" });
    const status = calinskiHarabaszIndex({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
