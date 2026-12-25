// smote trap test workflow (PM 2026-12-24t slice 7).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  smote,
  type SmoteResult,
  type SmoteSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface SmoteInput { mode: string; label: string }
export interface SmoteOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: SmoteResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: SmoteInput,
): SmoteOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(smote({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 })));
    lines.push(describe(smote({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(smote({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(smote({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 })));
    lines.push(attempt("bad-op", () => smote({ name: "main", op: "peek" } as unknown as SmoteSpec)));
    lines.push(attempt("reconfigure", () => smote({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 })));
    lines.push(attempt("query-before-configure", () => smote({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => smote({ name: "other", op: "configure", points: [[0, 0], [1]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 } as unknown as SmoteSpec)));
    lines.push(attempt("bad-labels", () => smote({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 9], neighbors: 2, count: 4, seed: 3 } as unknown as SmoteSpec)));
    lines.push(attempt("bad-neighbors", () => smote({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 0, count: 4, seed: 3 } as unknown as SmoteSpec)));
    lines.push(attempt("bad-count", () => smote({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 0, seed: 3 } as unknown as SmoteSpec)));
    lines.push(attempt("bad-seed", () => smote({ name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: -1 } as unknown as SmoteSpec)));
    lines.push(attempt("bad-probe", () => smote({ name: "main", op: "query", probe: 0 } as unknown as SmoteSpec)));
    lines.push(attempt("points-on-query", () => smote({ name: "main", op: "query", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], probe: 1 } as unknown as SmoteSpec)));
    lines.push(attempt("secret-name", () => smote({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => smote({ name: "main", op: "status", password: "x" } as unknown as SmoteSpec)));
    lines.push(attempt("unknown-field", () => smote({ name: "main", op: "status", retries: 3 } as unknown as SmoteSpec)));
    lines.push(`clean ${describe(smote({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(smote({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 })));
    lines.push(attempt("direct-garbage", () =>
      trap<SmoteSpec, SmoteResult>("smote", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<SmoteSpec, SmoteResult>("smote", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<SmoteSpec, SmoteResult>("smote", { name: "other", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: -1 })));
    lines.push(`clean ${describe(smote({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(smote({ name: "main", op: "configure", points: [[0, 0], [0, 1], [1, 0], [1, 1], [2, 0], [0, 2], [5, 5], [5, 6], [6, 5], [6, 6]], labels: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1], neighbors: 2, count: 4, seed: 3 })));
    const g = gate({ question: "finish smote?" });
    const status = smote({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
