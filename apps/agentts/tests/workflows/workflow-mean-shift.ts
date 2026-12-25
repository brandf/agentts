// mean-shift trap test workflow (PM
// 2026-12-24o slice 7). Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  meanShift,
  type MeanShiftResult,
  type MeanShiftSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface MeanShiftInput { mode: string; label: string }
export interface MeanShiftOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: MeanShiftResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: MeanShiftInput,
): MeanShiftOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(meanShift({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, iterations: 50 })));
    lines.push(describe(meanShift({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(meanShift({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(meanShift({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, iterations: 50 })));
    lines.push(attempt("bad-op", () => meanShift({ name: "main", op: "peek" } as unknown as MeanShiftSpec)));
    lines.push(attempt("reconfigure", () => meanShift({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, iterations: 50 })));
    lines.push(attempt("query-before-configure", () => meanShift({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => meanShift({ name: "other", op: "configure", points: [[0, 0], [1]], bandwidth: 1, iterations: 50 } as unknown as MeanShiftSpec)));
    lines.push(attempt("bad-bandwidth", () => meanShift({ name: "other", op: "configure", points: [[0, 0], [5, 5]], bandwidth: 0, iterations: 50 } as unknown as MeanShiftSpec)));
    lines.push(attempt("bad-probe", () => meanShift({ name: "main", op: "query", probe: 0 } as unknown as MeanShiftSpec)));
    lines.push(attempt("points-on-query", () => meanShift({ name: "main", op: "query", points: [[0, 0], [5, 5]], probe: 1 } as unknown as MeanShiftSpec)));
    lines.push(attempt("secret-name", () => meanShift({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => meanShift({ name: "main", op: "status", password: "x" } as unknown as MeanShiftSpec)));
    lines.push(attempt("unknown-field", () => meanShift({ name: "main", op: "status", retries: 3 } as unknown as MeanShiftSpec)));
    lines.push(`clean ${describe(meanShift({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(meanShift({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, iterations: 50 })));
    lines.push(attempt("direct-garbage", () =>
      trap<MeanShiftSpec, MeanShiftResult>("meanShift", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<MeanShiftSpec, MeanShiftResult>("meanShift", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-iterations", () =>
      trap<MeanShiftSpec, MeanShiftResult>("meanShift", { name: "other", op: "configure", points: [[0, 0], [5, 5]], bandwidth: 1, iterations: 0 })));
    lines.push(`clean ${describe(meanShift({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(meanShift({ name: "main", op: "configure", points: [[0, 0], [0.2, 0.1], [-0.1, 0.2], [0.1, -0.2], [5, 5], [5.2, 4.9], [4.8, 5.1], [5.1, 5.2]], bandwidth: 1, iterations: 50 })));
    const g = gate({ question: "finish mean-shift?" });
    const status = meanShift({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
