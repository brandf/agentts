// ransac trap test workflow (PM 2026-12-24v slice 2).
// Modes: basic/mock,
// hostile (named refusals caught around a clean
// act), direct-hostile, kill (act, park at a gate —
// driver SIGKILLed, gate answered while dead,
// restart replays exactly once, then on).
import {
  gate,
  ransac,
  type RansacResult,
  type RansacSpec,
} from "../../src/agentts";

declare function trap<I, O>(type: string, arg: unknown): O;

export interface RansacInput { mode: string; label: string }
export interface RansacOut { value: string; lines: string[] }

function attempt(label: string, fn: () => unknown): string {
  try {
    const r = fn() as { status?: string };
    return `${label} UNEXPECTED-OK status=${r?.status}`;
  } catch (e) {
    const rec = e as { name?: string; message?: string };
    return `${label} ${rec.name ?? "Error"}: ${String(rec.message ?? e).slice(0, 300)}`;
  }
}
function describe(r: RansacResult): string {
  return `${r.name}:${r.op}:${r.status}:key=${r.key ?? "-"}:value=${r.value ?? "-"}:items=${r.items.join(",") || "-"}:total=${r.total}:count=${r.count}:changed=${r.changed}:config=${r.config.join(";") || "-"}:computations=${r.computations.join(";") || "-"}`;
}

export default function run(
  input: RansacInput,
): RansacOut {
  const lines: string[] = [];
  if (input.mode === "basic" || input.mode === "mock") {
    lines.push(describe(ransac({ name: "main", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 })));
    lines.push(describe(ransac({ name: "main", op: "query", probe: 1 })));
    lines.push(describe(ransac({ name: "main", op: "status" })));
    return { value: `${input.mode}:${lines[0]}`, lines };
  }
  if (input.mode === "hostile") {
    lines.push(describe(ransac({ name: "main", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 })));
    lines.push(attempt("bad-op", () => ransac({ name: "main", op: "peek" } as unknown as RansacSpec)));
    lines.push(attempt("reconfigure", () => ransac({ name: "main", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 })));
    lines.push(attempt("query-before-configure", () => ransac({ name: "fresh", op: "query", probe: 1 })));
    lines.push(attempt("bad-points", () => ransac({ name: "other", op: "configure", points: [[0, 1], [1]], threshold: 0.5, iterations: 40, seed: 7 } as unknown as RansacSpec)));
    lines.push(attempt("bad-threshold", () => ransac({ name: "other", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0, iterations: 40, seed: 7 } as unknown as RansacSpec)));
    lines.push(attempt("bad-iterations", () => ransac({ name: "other", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 0, seed: 7 } as unknown as RansacSpec)));
    lines.push(attempt("bad-seed", () => ransac({ name: "other", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: -1 } as unknown as RansacSpec)));
    lines.push(attempt("bad-probe", () => ransac({ name: "main", op: "query", probe: 0 } as unknown as RansacSpec)));
    lines.push(attempt("points-on-query", () => ransac({ name: "main", op: "query", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], probe: 1 } as unknown as RansacSpec)));
    lines.push(attempt("secret-name", () => ransac({ name: "apiKey", op: "status" })));
    lines.push(attempt("secret-field", () => ransac({ name: "main", op: "status", password: "x" } as unknown as RansacSpec)));
    lines.push(attempt("unknown-field", () => ransac({ name: "main", op: "status", retries: 3 } as unknown as RansacSpec)));
    lines.push(`clean ${describe(ransac({ name: "main", op: "query", probe: 1 }))}`);
    return { value: "hostile-done", lines };
  }
  if (input.mode === "direct-hostile") {
    lines.push(describe(ransac({ name: "main", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 })));
    lines.push(attempt("direct-garbage", () =>
      trap<RansacSpec, RansacResult>("ransac", "just-a-string")));
    lines.push(attempt("direct-secret", () =>
      trap<RansacSpec, RansacResult>("ransac", { name: "main", op: "status", apiToken: "y" })));
    lines.push(attempt("direct-bad-seed", () =>
      trap<RansacSpec, RansacResult>("ransac", { name: "other", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: -1 })));
    lines.push(`clean ${describe(ransac({ name: "main", op: "status" }))}`);
    return { value: "direct-hostile-done", lines };
  }
  if (input.mode === "kill") {
    lines.push(describe(ransac({ name: "main", op: "configure", points: [[0, 1], [1, 3], [2, 5], [3, 7], [4, 9], [5, 11], [2, 20], [4, -10]], threshold: 0.5, iterations: 40, seed: 7 })));
    const g = gate({ question: "finish ransac?" });
    const status = ransac({ name: "main", op: "query", probe: 1 });
    return { value: `kill:${g.answer}:${describe(status)}`, lines };
  }
  throw new Error(`unknown mode ${input.mode}`);
}
